import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import express from 'express'
import type { Scenario } from '../../src/contracts/index.ts'
import { mountMcp, readMcpConfig } from '../../src/mcp/index.ts'
import { fixture, inProcess, origin } from './fixtures.ts'
import { protocol } from './protocol.ts'

function literal(value: unknown) {
  return JSON.stringify(value).replaceAll('<', '\\u003c')
}

// Anfitrión de prueba. El iframe intercambia mensajes MCP Apps con la implementación
// oficial y el anfitrión reenvía cada acción al servidor real de la prueba en memoria.
// Por defecto solo concede allow-scripts, el mínimo con el que debe funcionar el panel.
async function openPanel(page: Page, scenario: Scenario, options: {
  example?: boolean
  sandbox?: string
  openLinks?: 'ausente' | 'rechazo' | 'error'
} = {}) {
  const { example = false, sandbox = 'allow-scripts', openLinks } = options
  const hostCapabilities = { serverTools: {}, openLinks: openLinks === 'ausente' ? undefined : {} }
  const linkReply = openLinks === 'error' ? { error: { code: -32603, message: 'Apertura fallida' } } :
    { result: openLinks === 'rechazo' ? { isError: true } : {} }
  const { connect, authorize, web } = protocol()
  const { client } = await connect(example ? undefined : await authorize(true, scenario))
  const [resource] = (await client.listResources()).resources
  const [content] = (await client.readResource({ uri: resource.uri })).contents
  if (!('text' in content)) throw new Error('Falta el recurso HTML')
  const result = await client.callTool(example ?
    { name: 'ver_ejemplo', arguments: { scenario } } : { name: 'ver_caso', arguments: {} })
  const calls: unknown[] = []
  await page.exposeFunction('invokeTool', async (params: { name: string, arguments: Record<string, unknown> }) => {
    const { name, arguments: args } = params
    calls.push({ name, arguments: args })
    return client.callTool({ name, arguments: args })
  })
  await page.setContent(`<!doctype html><style>body{margin:0}iframe{width:100%;height:100vh;border:0}</style>
    <output></output><iframe title="MisioNero" sandbox="${sandbox}"></iframe>
    <script>
    const frame = document.querySelector('iframe')
    window.addEventListener('message', async event => {
      if (event.source !== frame.contentWindow) return
      const { id, method, params } = event.data
      const send = message => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*')
      if (method === 'ui/initialize') {
        send({ id, result: { protocolVersion: params.protocolVersion,
          hostInfo: { name: 'Prueba', version: '1' }, hostCapabilities: ${literal(hostCapabilities)},
          hostContext: {} } })
      } else if (method === 'ui/notifications/initialized') {
        send({ method: 'ui/notifications/tool-result', params: ${literal(result)} })
      } else if (method === 'tools/call') {
        send({ id, result: await window.invokeTool(params) })
      } else if (method === 'ui/open-link') {
        document.querySelector('output').textContent = params.url
        send({ id, ...${literal(linkReply)} })
      }
    })
    frame.srcdoc = ${literal(content.text)}
    </script>`)
  const panel = page.frameLocator('iframe')
  await expect(panel.getByRole('heading', { level: 1 })).toHaveText(scenario === 'academia' ? 'Academia' : 'Agenda')
  return { panel, client, calls, web, result }
}

test('Academia con teclado, actualización explícita y revisión web segura', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const { panel, calls, client, web } = await openPanel(page, 'academia')
  try {
    expect(calls).toHaveLength(0)
    await panel.getByText('Proponer cambios').press('Enter')
    await panel.getByLabel('Aforo del jueves').selectOption('7')
    await panel.getByRole('button', { name: 'Enviar propuesta' }).press('Enter')
    await expect(panel.getByText('Versión 2')).toBeVisible()
    await expect(panel.getByText('Clase del jueves', { exact: false })).toBeVisible()
    expect(calls).toEqual([{ name: 'proponer_cambio', arguments: {
      version: 1, change: { scenario: 'academia', capacity: 7 },
    } }])
    const link = panel.getByRole('link')
    await link.press('Enter')
    await expect(page.locator('output')).toHaveText(origin + '/?scenario=academia')
    await expect(panel.getByRole('textbox', { name: 'Dirección del caso' })).toBeHidden()
    await web.decide('invitado-a', 'academia', { version: 2, optionId: 'jueves', action: 'confirm' })
    await panel.getByRole('button', { name: 'Actualizar' }).press('Enter')
    // La decisión aparece en el estado del caso y se anuncia en el aviso accesible.
    const decided = 'Confirmado en la web · Clase del jueves'
    await expect(panel.getByRole('status')).toContainText('Caso actualizado. ' + decided)
    await expect(panel.locator('#state')).toContainText(decided)
    await expect(panel.locator('#state')).toBeVisible()
    await expect(panel.getByText('Proponer cambios')).toBeHidden()
    expect(calls).toHaveLength(2)
  } finally {
    await client.close()
  }
})

for (const openLinks of ['ausente', 'rechazo', 'error'] as const) {
  test('Revisión con teclado en un iframe sin ventanas emergentes · openLinks ' + openLinks, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const { panel, calls, client, result } = await openPanel(page, 'agenda', { openLinks })
    try {
      const url = origin + '/?scenario=agenda'
      expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining(url) }])
      await panel.getByRole('link', { name: 'Revisar el caso en la web' }).press('Enter')
      const address = panel.getByRole('textbox', { name: 'Dirección del caso' })
      await expect(address).toBeInViewport({ ratio: 1 })
      await expect(address).toHaveValue(url)
      await expect(address).toHaveJSProperty('readOnly', true)
      await expect(address).toBeFocused()
      await expect(address).toHaveJSProperty('selectionStart', 0)
      await expect(address).toHaveJSProperty('selectionEnd', url.length)
      await expect(panel.getByRole('status')).toContainText('navegador donde autorizaste el caso')
      await expect(page.locator('output')).toHaveText(openLinks === 'ausente' ? '' : url)
      expect(calls).toHaveLength(0)
    } finally {
      await client.close()
    }
  })
}

test('Agenda permite excluir un día y corregir una hora sin reenviar todo el caso', async ({ page }) => {
  const { panel, calls, client } = await openPanel(page, 'agenda')
  try {
    await panel.getByText('Proponer cambios').click()
    await panel.getByLabel('sábado').check()
    await panel.getByLabel('Hasta').fill('19:00')
    await panel.getByRole('button', { name: 'Enviar propuesta' }).click()
    await expect(panel.getByText('Versión 2')).toBeVisible()
    expect(calls).toEqual([{ name: 'proponer_cambio', arguments: {
      version: 1, change: { scenario: 'agenda', end: '19:00', excludeDays: ['sábado'] },
    } }])
  } finally {
    await client.close()
  }
})

for (const sandbox of ['allow-scripts', 'allow-scripts allow-forms']) {
  test('Intro valida los campos y envía una sola propuesta con ' + sandbox, async ({ page }) => {
    const { panel, calls, client, web } = await openPanel(page, 'agenda', { sandbox })
    try {
      await panel.getByText('Proponer cambios').click()
      const minutes = panel.getByLabel('Minutos')
      await minutes.fill('50')
      await panel.getByLabel('Huecos').press('Enter')
      await expect(minutes).toBeFocused()
      expect(calls).toHaveLength(0)
      await minutes.fill('60')
      await minutes.press('Enter')
      await expect(panel.getByText('Versión 2')).toBeVisible()
      await expect(panel.getByRole('status')).toContainText('Caso actualizado')
      const change = { scenario: 'agenda', minutes: 60 }
      expect(calls).toEqual([{ name: 'proponer_cambio', arguments: { version: 1, change } }])
      const { version, rules } = (await web.read('invitado-a', 'agenda')).case
      expect(version).toBe(2)
      expect(rules).toMatchObject(change)
    } finally {
      await client.close()
    }
  })
}

test('El panel público permite actualizar el ejemplo y muestra la dirección sin exigir autorización', async ({ page }) => {
  const { panel, calls, client } = await openPanel(page, 'agenda', { example: true, openLinks: 'ausente' })
  try {
    await expect(panel.getByText('Ejemplo ficticio · Solo lectura')).toBeVisible()
    await expect(panel.getByText('Proponer cambios')).toBeHidden()
    await panel.getByRole('link', { name: 'Abrir un caso propio en la web' }).click()
    const address = panel.getByRole('textbox', { name: 'Dirección del caso' })
    await expect(address).toHaveValue(origin + '/?scenario=agenda')
    await expect(panel.getByRole('status')).toContainText('en tu navegador')
    await panel.getByRole('button', { name: 'Actualizar' }).click()
    await expect(panel.getByRole('status')).toContainText('Caso actualizado')
    await expect(address).toBeHidden()
    expect(calls).toEqual([{ name: 'ver_ejemplo', arguments: { scenario: 'agenda' } }])
  } finally {
    await client.close()
  }
})

test('El consentimiento conserva Origin, oculta la consulta y exige elegir un solo caso', async ({ page }) => {
  const { deps, start, grants } = fixture()
  const profile = { id: 'prueba', name: 'Asistente', redirectUri: 'https://cliente.example/volver', allowPropose: true }
  const app = express()
  mountMcp(app, deps, readMcpConfig({ MCP_ENABLED: 'true', MCP_CLIENTS: JSON.stringify([profile]) }))
  const send = inProcess(app)
  const { authorizationUrl } = await start(profile)
  const posts: string[] = []
  let validOrigin = true
  let privateQuery = true
  await page.route('**/*', async route => {
    const request = route.request()
    const target = new URL(request.url())
    const headers = await request.allHeaders()
    privateQuery &&= !headers.referer || headers.referer === origin + '/'
    if (target.origin + target.pathname === profile.redirectUri) {
      return route.fulfill({ contentType: 'text/plain', body: 'Vuelta al asistente' })
    }
    if (target.origin !== origin) return route.abort()
    if (request.method() === 'POST') {
      validOrigin &&= headers.origin === origin
      posts.push(target.pathname)
    }
    if (target.pathname === '/api/session') return route.fulfill({ json: { csrf: 'valido' } })
    const response = await send(target, {
      method: request.method(), body: request.postData(), headers: {
        origin: headers.origin ?? '', 'content-type': headers['content-type'] ?? '',
        'x-csrf-token': headers['x-csrf-token'] ?? '',
      },
    })
    return route.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers), body: await response.text(),
    })
  })
  await page.goto(authorizationUrl.href)
  const submit = page.getByRole('button', { name: 'Autorizar el caso elegido' })
  await expect(submit).toBeEnabled()
  await expect(page.getByRole('checkbox')).not.toBeChecked()
  await submit.click()
  expect(grants.size).toBe(0)
  await page.getByLabel('Agenda · huecos disponibles').check()
  await submit.click()
  await expect(page.getByText('Vuelta al asistente')).toBeVisible()
  expect(validOrigin && privateQuery).toBe(true)
  expect(posts).toEqual(['/api/session', '/oauth/bind', '/oauth/consent'])
  expect(grants.size).toBe(1)
  const [grant] = grants.values()
  expect(grant.scenario).toBe('agenda')
  expect(grant.scopes).toEqual(['case:read'])
})
