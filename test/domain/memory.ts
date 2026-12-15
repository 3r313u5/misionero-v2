import { DomainError, GUEST_TTL_MS, MAX_MESSAGES } from '../../src/contracts/index.ts'
import type { CaseState, ChatMessage, Grant, Guest, Store } from '../../src/contracts/index.ts'

// Doble para pruebas en proceso. No hay ningún await entre la instantánea y la escritura.
export function createMemoryStore(now: () => number = Date.now) {
  const guests = new Map<string, Guest>()
  const grants = new Map<string, Grant>()
  const cases = new Map<string, { state: CaseState | null, messages: ChatMessage[] }>()
  const documents = new Map<string, { value: unknown, expiresAt: number }>()
  const usage = new Map<string, number>()
  const metrics = { writes: 0, decisions: 0, calls: 0, historyReads: 0 }

  function guestFor(id: string) {
    const guest = guests.get(id)
    if (!guest || guest.expiresAt <= now()) throw new DomainError('SESSION_EXPIRED')
    return guest
  }

  function grantFor(id: string) {
    const grant = grants.get(id)
    if (!grant || grant.revokedAt !== null || grant.expiresAt <= now()) return null
    return grant
  }

  function readDocument(key: string) {
    const document = documents.get(key)
    if (!document || document.expiresAt <= now()) return null
    return structuredClone(document.value)
  }

  const store: Store = {
    async createGuest(guest) {
      if (guests.has(guest.id)) throw new DomainError('INVALID_INPUT')
      guests.set(guest.id, structuredClone(guest))
    },
    async getGuest(id) {
      return structuredClone(guests.get(id) ?? null)
    },
    async withCase(key, run) {
      const grant = 'grantId' in key ? grantFor(key.grantId) : null
      if ('grantId' in key && !grant) throw new DomainError('FORBIDDEN')
      const owner = grant ?? key
      if (!('guestId' in owner)) throw new DomainError('FORBIDDEN')
      const { guestId, scenario } = owner
      const guest = guestFor(guestId)
      const id = JSON.stringify([guestId, scenario])
      const current = cases.get(id) ?? { state: null, messages: [] }
      if (!grant) metrics.historyReads++
      const mutation = run(structuredClone({
        now: now(), guest, grant, scenario, state: current.state, messages: grant ? [] : current.messages,
      }))
      if (mutation.state || mutation.append) {
        metrics.writes++
        if (mutation.state?.decision) metrics.decisions++
        cases.set(id, structuredClone({
          state: mutation.state ?? current.state,
          messages: [...current.messages, ...(mutation.append ?? [])].slice(-MAX_MESSAGES),
        }))
      }
      return mutation.result
    },
    async reserveAi(guestId, budget) {
      guestFor(guestId)
      const day = 'utc-' + Math.floor(now() / GUEST_TTL_MS)
      const guest = 'guest-' + guestId
      const total = usage.get(day) ?? 0
      const individual = usage.get(guest) ?? 0
      if (total >= budget.global || individual >= budget.perGuest) throw new DomainError('AI_QUOTA')
      usage.set(day, total + 1)
      usage.set(guest, individual + 1)
      metrics.calls++
    },
    async addGrant(grant) {
      guestFor(grant.guestId)
      if (grants.has(grant.id)) throw new DomainError('INVALID_INPUT')
      grants.set(grant.id, structuredClone(grant))
    },
    async getGrant(id) {
      return structuredClone(grantFor(id))
    },
    async listGrants(guestId) {
      guestFor(guestId)
      return structuredClone([...grants.values()].filter(grant => grant.guestId === guestId))
    },
    async revokeGrant(guestId, grantId) {
      guestFor(guestId)
      const grant = grants.get(grantId)
      if (grant?.guestId === guestId && grant.revokedAt === null) grant.revokedAt = now()
    },
    oauth: {
      async put(key, value, expiresAt) { documents.set(key, { value: structuredClone(value), expiresAt }) },
      async get(key) { return readDocument(key) },
      async take(key) {
        const result = readDocument(key)
        documents.delete(key)
        return result
      },
      async delete(key) { documents.delete(key) },
    },
  }
  return { store, metrics }
}
