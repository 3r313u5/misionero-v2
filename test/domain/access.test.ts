import assert from 'node:assert/strict'
import test from 'node:test'
import { GUEST_TTL_MS } from '../../src/contracts/index.ts'
import type { GrantRequest, Proposal, Snapshot, Store } from '../../src/contracts/index.ts'
import { createService } from '../../src/domain/index.ts'
import { createMemoryStore } from './memory.ts'

const request: GrantRequest = {
  id: 'permiso-a', clientId: 'cliente', scenario: 'academia', scopes: ['case:read', 'case:propose'],
}
const enlarge: Proposal = { version: 1, change: { scenario: 'academia', capacity: 7 } }

test('el ejemplo no abre sesión ni guarda cambios y la superficie MCP carece de decisión y chat', () => {
  const { store, metrics } = createMemoryStore()
  const { mcp } = createService({ store })
  assert.deepEqual(Object.keys(mcp).sort(), ['example', 'propose', 'read'])
  const example = mcp.example('academia')
  example.options.length = 0
  assert.equal(mcp.example('academia').options[0].id, 'viernes')
  assert.throws(() => mcp.example('otro' as 'agenda'), { code: 'INVALID_INPUT' })
  assert.deepEqual(metrics, { writes: 0, decisions: 0, calls: 0, historyReads: 0 })
})

test('el permiso se limita a su titular y al caso elegido, se comprueba de nuevo tras desconectar', async () => {
  const { store, metrics } = createMemoryStore()
  const { web, mcp, access } = createService({ store })
  await web.createGuest('a')
  await web.createGuest('b')
  await access.authorize('a', request)
  await access.authorize('b', { ...request, id: 'permiso-b', scopes: ['case:read'] })
  await assert.rejects(mcp.read('inexistente'), { code: 'FORBIDDEN' })
  await assert.rejects(mcp.propose('permiso-b', enlarge), { code: 'FORBIDDEN' })
  await assert.rejects(mcp.propose(request.id, { version: 1, change: { scenario: 'agenda', count: 1 } }),
    { code: 'INVALID_INPUT' })
  const forged = { ...enlarge, action: 'confirm', optionId: 'jueves' }
  await assert.rejects(mcp.propose(request.id, forged), { code: 'INVALID_INPUT' })
  await mcp.propose(request.id, enlarge)
  assert.equal((await mcp.read('permiso-b')).version, 1)
  assert.equal(metrics.historyReads, 0)
  assert.equal((await web.read('a', 'agenda')).case.version, 1)
  assert.equal((await web.read('b', 'academia')).case.version, 1)
  assert.equal((await web.read('a', 'academia')).case.version, 2)
  const [grant] = await web.listGrants('a')
  assert.equal(grant.id, request.id)
  assert.equal('guestId' in grant, false)
  await web.revoke('b', request.id)
  assert.equal((await access.resolve(request.id)).guestId, 'a')
  await web.revoke('a', request.id)
  await web.revoke('a', request.id)
  assert.deepEqual(await web.listGrants('a'), [])
  await assert.rejects(access.resolve(request.id), { code: 'FORBIDDEN' })
  await assert.rejects(mcp.read(request.id), { code: 'FORBIDDEN' })
  await assert.rejects(mcp.propose(request.id, { ...enlarge, version: 2 }), { code: 'FORBIDDEN' })
  assert.equal((await mcp.read('permiso-b')).scenario, 'academia')
  assert.equal(metrics.calls, 0)
  assert.equal(metrics.decisions, 0)
})

test('caducidad absoluta a las 24 horas incluso para un permiso creado en el último instante', async () => {
  let time = Date.UTC(2026, 11, 15, 23)
  const now = () => time
  const { store } = createMemoryStore(now)
  const { web, mcp, access } = createService({ store, now })
  const guest = await web.createGuest('a')
  assert.equal(guest.expiresAt, time + 86_400_000)
  time += GUEST_TTL_MS - 1
  assert.deepEqual(await web.getGuest('a'), guest)
  const grant = await access.authorize('a', request)
  assert.equal(grant.expiresAt, guest.expiresAt)
  assert.equal((await mcp.read(grant.id)).version, 1)
  time++
  await assert.rejects(web.getGuest('a'), { code: 'SESSION_EXPIRED' })
  await assert.rejects(web.read('a', 'agenda'), { code: 'SESSION_EXPIRED' })
  await assert.rejects(web.decide('a', 'academia', { action: 'confirm', optionId: 'viernes', version: 1 }),
    { code: 'SESSION_EXPIRED' })
  await assert.rejects(web.listGrants('a'), { code: 'SESSION_EXPIRED' })
  await assert.rejects(access.authorize('a', { ...request, id: 'nuevo' }), { code: 'SESSION_EXPIRED' })
  await assert.rejects(access.resolve(grant.id), { code: 'FORBIDDEN' })
  await assert.rejects(mcp.read(grant.id), { code: 'FORBIDDEN' })
})

test('las concesiones requieren lectura y solo pueden añadir propuesta', async () => {
  const { store } = createMemoryStore()
  const { web, access } = createService({ store })
  await web.createGuest('a')
  for (const scopes of [[], ['case:propose'], ['case:read', 'case:decide'], ['case:read', 'case:read']]) {
    await assert.rejects(access.authorize('a', { ...request, scopes } as GrantRequest), { code: 'INVALID_INPUT' })
  }
  const extended = { ...request, expiresAt: Number.MAX_SAFE_INTEGER }
  await assert.rejects(access.authorize('a', extended), { code: 'INVALID_INPUT' })
  assert.deepEqual(await web.listGrants('a'), [])
})

test('el dominio comprueba la instantánea bajo bloqueo y proyecta solo datos estructurados', async () => {
  const { store } = createMemoryStore()
  const { web, access } = createService({ store })
  await web.createGuest('a')
  await web.propose('a', 'academia', enlarge)
  await access.authorize('a', request)
  const expected = (await web.read('a', 'academia')).case
  function altered(change: (snapshot: Snapshot) => void) {
    const adapter: Store = {
      ...store,
      withCase(key, run) {
        return store.withCase(key, snapshot => {
          change(snapshot)
          return run(snapshot)
        })
      },
    }
    return createService({ store: adapter }).mcp
  }
  const projected = await altered(snapshot => {
    snapshot.messages = [{ role: 'user', text: 'transcripción ficticia' }]
    assert.ok(snapshot.state)
    Object.assign(snapshot.state, { transcript: snapshot.messages, options: ['inventada'] })
    Object.assign(snapshot.state.rules, { guestId: 'interno' })
  }).read(request.id)
  assert.deepEqual(projected, expected)
  const tampering: ((snapshot: Snapshot) => void)[] = [
    snap => { snap.guest.id = 'b' },
    snap => { snap.scenario = 'agenda' },
    snap => { snap.guest.expiresAt = snap.now },
    snap => { snap.grant = null },
    snap => { snap.grant!.id = 'otro' },
    snap => { snap.grant!.revokedAt = snap.now },
    snap => { snap.grant!.expiresAt = snap.now },
    snap => { snap.grant!.scopes = [] },
  ]
  for (const change of tampering) {
    await assert.rejects(altered(change).read(request.id), { code: 'FORBIDDEN' })
  }
})
