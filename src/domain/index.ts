import { DomainError, GUEST_TTL_MS, MAX_MESSAGES } from '../contracts/index.ts'
import type {
  Ai, AiInput, AiResult, Budget, CaseKey, CaseState, ChatMessage, Grant, Guest,
  Mutation, Scope, Service, Snapshot, Store, Thread,
} from '../contracts/index.ts'
import { checkOpen, decide, load, propose, view } from './cases.ts'
import { configure } from './rules.ts'
import type { Policy } from './rules.ts'
import { fields, isActive, isScenario, isText, isVersion, requireThat } from './validation.ts'

export type { Policy } from './rules.ts'

export interface ServiceOptions {
  store: Store
  ai?: Ai
  budget?: Budget
  now?: () => number
  policy?: Partial<Policy>
}

function validScopes(scopes: Scope[]) {
  return Array.isArray(scopes) && scopes.includes('case:read')
    && (scopes.length === 1 || (scopes.length === 2 && scopes.includes('case:propose')))
}

function activeGrant(grant: Grant | null, id: string, now: number): asserts grant is Grant {
  requireThat(grant && grant.id === id && grant.revokedAt === null && isActive(grant.expiresAt, now)
    && isScenario(grant.scenario) && validScopes(grant.scopes), 'FORBIDDEN')
}

type Operation = Scope | 'web:decide'

function checkSnapshot(key: CaseKey, snap: Snapshot, scope: Operation) {
  const { guest, grant, now, scenario } = snap
  if ('guestId' in key) {
    requireThat(guest.id === key.guestId && isActive(guest.expiresAt, now), 'SESSION_EXPIRED')
    requireThat(grant === null && scenario === key.scenario, 'FORBIDDEN')
  } else {
    activeGrant(grant, key.grantId, now)
    requireThat(scope !== 'web:decide' && grant.guestId === guest.id
      && grant.scenario === scenario && grant.scopes.includes(scope)
      && isActive(guest.expiresAt, now) && grant.expiresAt <= guest.expiresAt, 'FORBIDDEN')
  }
}

function changed(before: CaseState, after: CaseState) {
  return before === after ? {} : { state: after }
}

function enabled(budget: Budget | undefined): budget is Budget {
  return !!budget && Number.isSafeInteger(budget.global) && budget.global > 0
    && Number.isSafeInteger(budget.perGuest) && budget.perGuest > 0
}

// Separar los datos del proveedor de los errores que se devuelven al visitante.
async function interpret(ai: Ai, input: AiInput): Promise<AiResult> {
  try {
    const result = await ai.interpret(input)
    fields(result, ['change', 'reply'])
    requireThat(isText(result.reply))
    return result
  } catch (error) {
    if (error instanceof DomainError && error.code === 'AI_QUOTA') throw error
    throw new DomainError('AI_UNAVAILABLE')
  }
}

export function createService({ store, ai, budget, now = Date.now, policy: config }: ServiceOptions): Service {
  const policy = configure(config)
  const limits = budget && { global: budget.global, perGuest: budget.perGuest }

  async function getGuest(id: string): Promise<Guest> {
    requireThat(isText(id), 'SESSION_EXPIRED')
    const guest = await store.getGuest(id)
    requireThat(guest && guest.id === id && isActive(guest.expiresAt, now()), 'SESSION_EXPIRED')
    return { id, expiresAt: guest.expiresAt }
  }

  async function run<T>(
    key: CaseKey,
    scope: Operation,
    apply: (state: CaseState, messages: ChatMessage[]) => Mutation<T>,
  ): Promise<T> {
    if ('guestId' in key) {
      requireThat(isText(key.guestId), 'SESSION_EXPIRED')
      requireThat(isScenario(key.scenario))
    } else {
      requireThat(isText(key.grantId), 'FORBIDDEN')
    }
    return store.withCase(key, snapshot => {
      checkSnapshot(key, snapshot, scope)
      return apply(load(snapshot.scenario, snapshot.state), snapshot.messages)
    })
  }

  function thread(state: CaseState, messages: ChatMessage[]): Thread {
    return { case: view(state, policy), messages: messages.slice(-MAX_MESSAGES).map(({ role, text }) => ({ role, text })) }
  }

  return {
    web: {
      async createGuest(id) {
        requireThat(isText(id))
        const guest = { id, expiresAt: now() + GUEST_TTL_MS }
        await store.createGuest(guest)
        return guest
      },
      getGuest,
      read(guestId, scenario) {
        return run({ guestId, scenario }, 'case:read', (state, messages) => ({ result: thread(state, messages) }))
      },
      propose(guestId, scenario, proposal) {
        return run({ guestId, scenario }, 'case:propose', (state, messages) => {
          const next = propose(state, proposal, 'web', policy)
          return { ...changed(state, next), result: thread(next, messages) }
        })
      },
      decide(guestId, scenario, decision) {
        return run({ guestId, scenario }, 'web:decide', (state, messages) => {
          const next = decide(state, decision, policy)
          return { ...changed(state, next), result: thread(next, messages) }
        })
      },
      async chat(guestId, scenario, input) {
        fields(input, ['version', 'text', 'consent'])
        const { version, text, consent } = input
        requireThat(consent === true && isVersion(version) && isText(text, policy.recepcion.maxText))
        const key = { guestId, scenario }
        const current = await run(key, 'case:read', state => {
          checkOpen(state, version)
          return { result: view(state, policy) }
        })
        requireThat(ai && enabled(limits), 'AI_UNAVAILABLE')
        await store.reserveAi(guestId, limits)
        // Nunca mantener una transacción abierta mientras responde un proveedor.
        const { change, reply } = await interpret(ai, { text, case: current })
        return run(key, 'case:propose', (state, messages) => {
          let next = state
          if (change === null) {
            checkOpen(state, version)
          } else {
            try {
              next = propose(state, { version, change }, 'ai', policy)
            } catch (error) {
              if (error instanceof DomainError && error.code === 'INVALID_INPUT') throw new DomainError('AI_UNAVAILABLE')
              throw error
            }
          }
          const append: ChatMessage[] = [{ role: 'user', text }, { role: 'assistant', text: reply }]
          return { ...changed(state, next), append, result: thread(next, [...messages, ...append]) }
        })
      },
      async listGrants(guestId) {
        requireThat(isText(guestId), 'SESSION_EXPIRED')
        const grants = await store.listGrants(guestId)
        const time = now()
        return grants.filter(grant => grant.guestId === guestId && grant.revokedAt === null
          && isActive(grant.expiresAt, time)).map(({ id, clientId, scenario, scopes, expiresAt }) =>
          ({ id, clientId, scenario, scopes: [...scopes], expiresAt, revokedAt: null }))
      },
      async revoke(guestId, grantId) {
        requireThat(isText(guestId), 'SESSION_EXPIRED')
        requireThat(isText(grantId))
        await store.revokeGrant(guestId, grantId)
      },
    },
    access: {
      async authorize(guestId, request) {
        fields(request, ['id', 'clientId', 'scenario', 'scopes'])
        const { id, clientId, scenario } = request
        requireThat(isText(id) && isText(clientId) && isScenario(scenario) && validScopes(request.scopes))
        const scopes = [...request.scopes]
        const { expiresAt } = await getGuest(guestId)
        const grant = { id, guestId, clientId, scenario, scopes, expiresAt, revokedAt: null }
        await store.addGrant(grant)
        return grant
      },
      async resolve(id) {
        requireThat(isText(id), 'FORBIDDEN')
        const grant = await store.getGrant(id)
        activeGrant(grant, id, now())
        return grant
      },
    },
    mcp: {
      example(scenario) {
        return view(load(scenario, null), policy)
      },
      read(grantId) {
        return run({ grantId }, 'case:read', state => ({ result: view(state, policy) }))
      },
      propose(grantId, proposal) {
        return run({ grantId }, 'case:propose', state => {
          const next = propose(state, proposal, 'mcp', policy)
          return { ...changed(state, next), result: view(next, policy) }
        })
      },
    },
  }
}
