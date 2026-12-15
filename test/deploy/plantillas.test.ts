import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

// Coolify entrega todas las variables de un recurso a cada uno de sus componentes.
// Lo que interpola una plantilla es lo que acaban recibiendo todos ellos.
const folder = new URL('../../deploy/', import.meta.url)
const base = template('compose.postgres.yaml')
const web = template('compose.yaml')

function template(name: string): string {
  return readFileSync(new URL(name, folder), 'utf8').replace(/\r\n/g, '\n').replace(/^\s*#.*\n/gm, '')
}

function block(text: string, key: string): string {
  return text.split(/^(?=\S)/m).find(part => part.startsWith(`${key}:`))?.trimEnd() ?? ''
}

function components(text: string): string[] {
  return [...block(text, 'services').matchAll(/^ {2}(\S+):/gm)].map(match => match[1])
}

function variables(text: string): string[] {
  const names = text.replaceAll('$$', '').matchAll(/\$\{?([A-Za-z_]\w*)/g)
  return [...new Set([...names].map(match => match[1]))].sort()
}

test('la base y la web son dos recursos con un componente cada uno', () => {
  assert.deepEqual(readdirSync(folder).filter(name => /\.ya?ml$/.test(name)).sort(),
    ['compose.postgres.yaml', 'compose.yaml'])
  assert.deepEqual(components(base), ['postgres'])
  assert.deepEqual(components(web), ['web'])
})

test('cada plantilla solo pide las variables de su recurso', () => {
  assert.deepEqual(variables(base), ['SERVICE_PASSWORD_64_ADMIN'])
  assert.deepEqual(variables(web),
    ['DATABASE_URL', 'MCP_CLIENTS', 'MCP_ENABLED', 'MISIO_NETWORK', 'MISIO_SHA', 'PUBLIC_ORIGIN'])
  assert.match(web, /^ {6}DATABASE_URL: \$\{DATABASE_URL:\?\}$/m)
  assert.doesNotMatch(web, /postgres|owner|admin|password|token|secret/i)
})

test('los recursos solo comparten la red interna de datos, sin puertos en el anfitrión', () => {
  assert.equal(block(base, 'networks'), 'networks:\n  datos:\n    internal: true')
  assert.equal(block(web, 'networks'),
    'networks:\n  datos:\n    external: true\n    name: ${MISIO_NETWORK:?}')
  for (const text of [base, web]) {
    assert.doesNotMatch(text, /(?:^|[\s{,])(?:ports|env_file|include|extends|network_mode|configs|secrets)\s*:/m)
  }
})
