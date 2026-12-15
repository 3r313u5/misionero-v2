// area: datos
import { isDeepStrictEqual } from 'node:util'
import type { Pool } from 'pg'
import { DomainError, MAX_MESSAGES } from '../contracts/index.ts'
import type { CaseKey, CaseState, ChatMessage, Mutation, Snapshot } from '../contracts/index.ts'
import { checkTime, lockGrant, lockGuest } from './access.ts'
import { transaction } from './database.ts'

interface Row {
  state: CaseState | null
  messages?: ChatMessage[]
}

// El dominio decide disponibilidad y aplica las reglas. Esta barrera impide
// sustituir una decisión persistida o publicar otra versión bajo el mismo efecto.
export function prepare<T>(snapshot: Snapshot, run: (snapshot: Snapshot) => Mutation<T>) {
  const { state: prior, grant, scenario } = snapshot
  const { state, append, result } = run(structuredClone(snapshot))
  if (grant && (append?.length || state?.decision || (state && !grant.scopes.includes('case:propose')))) {
    throw new DomainError('FORBIDDEN')
  }
  if (prior?.decision) {
    if (append?.length || (state && !isDeepStrictEqual(state, prior))) throw new DomainError('ALREADY_DECIDED')
    return { result }
  }
  if (state) {
    const version = prior?.version ?? 1
    if (state.rules.scenario !== scenario) throw new DomainError('FORBIDDEN')
    const sameVersion = state.version === version
    if (!sameVersion && state.version !== version + 1) throw new DomainError('VERSION_CONFLICT')
    if (sameVersion && prior && !isDeepStrictEqual(state.rules, prior.rules)) throw new DomainError('VERSION_CONFLICT')
    if (state.decision && (!sameVersion || state.decision.version !== version)) {
      throw new DomainError('VERSION_CONFLICT')
    }
  }
  const messages = append?.length ? snapshot.messages.concat(append).slice(-MAX_MESSAGES) : undefined
  return { result, state, messages }
}

export function withCase<T>(pool: Pool, key: CaseKey, run: (snapshot: Snapshot) => Mutation<T>): Promise<T> {
  return transaction(pool, async client => {
    const guest = await lockGuest(client, key)
    const grant = 'grantId' in key ? await lockGrant(client, guest.id, key.grantId) : null
    const scenario = 'grantId' in key ? grant!.scenario : key.scenario
    const params = [guest.id, scenario]
    // La consulta de MCP no proyecta el historial, ni siquiera para filtrarlo en Node.
    const { rows } = await client.query<Row>(`SELECT state${grant ? '' : ', messages'}
      FROM misio.cases WHERE guest_id = $1 AND scenario = $2 FOR UPDATE`, params)
    if (!rows.length) throw new DomainError('NOT_FOUND')
    const now = await checkTime(client, guest, grant)
    const { result, state, messages } = prepare({
      guest, grant, scenario, now, state: rows[0].state, messages: rows[0].messages ?? [],
    }, run)

    if (state || messages) {
      const fields: string[] = []
      if (state) {
        params.push(JSON.stringify(state))
        fields.push(`state = $${params.length}::jsonb`)
      }
      if (messages) {
        params.push(JSON.stringify(messages))
        fields.push(`messages = $${params.length}::jsonb`)
      }
      await client.query(`UPDATE misio.cases SET ${fields.join(', ')}
        WHERE guest_id = $1 AND scenario = $2`, params)
      await checkTime(client, guest, grant)
    }
    return result
  })
}
