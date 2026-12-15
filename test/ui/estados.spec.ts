import { expect, test } from '@playwright/test'

// Se aíslan los estados que no ofrece la configuración normal de CI.
// Las sesiones y los casos siguen en el servicio de prueba. Ninguna petición llega a un modelo.

test('el chat exige consentimiento y conserva el borrador por caso cuando falla la IA', async ({ page }) => {
  await page.route('**/api/capabilities', route => route.fulfill({
    json: { ai: true, mcpExample: false, mcpLink: false },
  }))
  const requests: unknown[] = []
  await page.route('**/api/cases/*/chat', route => {
    requests.push(route.request().postDataJSON())
    return route.fulfill({ status: 429, json: { error: { code: 'AI_QUOTA' } } })
  })
  await page.goto('/?scenario=agenda')
  const input = page.getByRole('textbox', { name: 'Mensaje' })
  const consent = page.getByRole('checkbox', { name: /Cloudflare Workers AI/ })
  const send = page.getByRole('button', { name: 'Enviar', exact: true })
  const text = 'Quiero excluir el sábado'
  await input.fill(text)
  await expect(send).toBeDisabled()
  await expect(consent).not.toBeChecked()
  expect(requests).toEqual([])
  await consent.check()
  await send.click()
  await expect(page.getByRole('alert')).toContainText('Se ha agotado la cuota')
  await expect(consent).not.toBeChecked()
  await expect(send).toBeDisabled()
  await expect(page.getByRole('log')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Ajustar' })).toBeEnabled()
  await page.getByRole('link', { name: 'Academia' }).click()
  await expect(input).toHaveValue('')
  await page.getByRole('link', { name: 'Agenda' }).click()
  await expect(input).toHaveValue(text)
  await expect(consent).not.toBeChecked()
  expect(requests).toEqual([{ version: 1, text, consent: true }])
})

test('vinculación habilitada, alcance, caducidad y revocación del permiso', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.route('**/api/capabilities', route => route.fulfill({
    json: { ai: false, mcpExample: true, mcpLink: true },
  }))
  const grant = { scenario: 'agenda', clientId: 'ejemplo', scopes: ['case:read', 'case:propose'], revokedAt: null }
  await page.route('**/api/grants', route => route.fulfill({ json: { grants: [
    { ...grant, id: 'permiso', expiresAt: Date.now() + 60_000 },
    { ...grant, id: 'anterior', expiresAt: Date.now() - 60_000 },
  ] } }))
  const deletes: string[] = []
  await page.route('**/api/grants/permiso', route => {
    const req = route.request()
    if (req.headers()['x-csrf-token']) deletes.push(req.method())
    return route.fulfill({ status: 204 })
  })
  await page.goto('/?scenario=agenda')
  await page.getByRole('button', { name: /Usar mi asistente/ }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('dirección para vincular', { exact: true }))
    .toHaveValue(new URL('/mcp', page.url()).href)
  await expect(dialog).toContainText('Lectura y propuestas')
  await expect(dialog).toContainText('Permiso caducado')
  const revoke = dialog.getByRole('button', { name: /Revocar acceso/ })
  await expect(revoke).toHaveCount(1)
  await revoke.click()
  await expect(dialog).toContainText('Permiso revocado')
  await expect(revoke).toHaveCount(0)
  expect(deletes).toEqual(['DELETE'])
})

test('un fallo de lectura permite reintentar y la caducidad retira la propuesta sin reenviarla', async ({ page }) => {
  await page.route('**/api/cases/academia', route => route.abort(), { times: 1 })
  const decisions: string[] = []
  await page.route('**/api/cases/academia/decide', route => {
    decisions.push(route.request().method())
    return route.fulfill({ status: 401, json: { error: { code: 'SESSION_EXPIRED' } } })
  })
  await page.goto('/?scenario=academia')
  await expect(page.getByRole('alert')).toContainText('No se ha podido actualizar')
  await page.getByRole('button', { name: 'Reintentar' }).click()
  const review = page.getByRole('button', { name: 'Revisar y decidir' })
  await review.click()
  await page.getByRole('button', { name: 'Confirmar reserva' }).click()
  await expect(page.getByRole('alert')).toContainText('sesión ya no es válida')
  await expect(review).toHaveCount(0)
  await expect(page.getByRole('complementary')).not.toContainText('Recepción')
  await page.getByRole('button', { name: 'Volver a entrar' }).click()
  await expect(review).toBeVisible()
  expect(decisions).toEqual(['POST'])
})

test('si se pierde una respuesta se consulta el caso antes de volver a decidir', async ({ page }) => {
  const decisions: unknown[] = []
  let reads = 0
  page.on('request', request => {
    if (request.url().endsWith('/api/cases/agenda')) reads++
    if (request.url().endsWith('/decide')) decisions.push(request.postDataJSON())
  })
  await page.route('**/api/cases/agenda/decide', route => route.abort(), { times: 1 })
  await page.goto('/?scenario=agenda')
  const review = page.getByRole('button', { name: 'Revisar y decidir' })
  const confirm = page.getByRole('button', { name: 'Confirmar agenda' })
  await review.click()
  await confirm.click()
  await expect(page.getByRole('alert')).toContainText('Comprueba el estado actual')
  expect(reads).toBe(2)
  const choice = { version: 1, optionId: 'plan', action: 'confirm' }
  expect(decisions).toEqual([choice])
  await review.click()
  await confirm.click()
  await expect(page.getByRole('heading', { name: 'Agenda confirmada' })).toBeVisible()
  expect(decisions).toEqual([choice, choice])
  expect(reads).toBe(2)
})
