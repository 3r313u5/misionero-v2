import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Scenario } from '../../src/contracts/index.ts'

const propose = (page: Page) => page.getByRole('button', { name: 'Aplicar cambios' })
const adjust = (page: Page) => page.getByRole('button', { name: 'Ajustar', exact: true })
const review = (page: Page) => page.getByRole('button', { name: 'Revisar y decidir' })
const card = (page: Page, version: number) => page.getByRole('region', { name: 'Propuesta ' + version })

async function open(page: Page, scenario: Scenario) {
  await page.goto('/?scenario=' + scenario)
  await expect(card(page, 1)).toBeVisible()
}

async function fits(page: Page) {
  for (const selector of ['html', 'dialog[open]']) {
    const overflow = await page.locator(selector).evaluateAll(elements =>
      elements.some(item => item.scrollWidth > item.clientWidth + 1))
    expect(overflow).toBe(false)
  }
}

for (const scenario of ['academia', 'agenda'] as const) {
  test('vista inicial de ' + scenario, async ({ page }, info) => {
    const errors: string[] = []
    const calls: string[] = []
    page.on('pageerror', error => errors.push(error.name))
    page.on('request', request => {
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/')) calls.push(path)
    })
    await open(page, scenario)
    await expect(page.getByRole('link', { name: new RegExp(scenario, 'i') })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      scenario === 'academia' ? 'Recuperar una clase' : 'Preparar una presentación')
    await expect(page.getByRole('complementary').getByRole('heading', { level: 3 }))
      .toHaveText(['Recepción', 'Planificación', 'Revisión', 'Registro'])
    await expect(page.getByText('Chat web desactivado')).toBeVisible()
    await expect(page.getByRole('textbox')).toHaveCount(0)
    await expect(page.getByRole('log')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Usar mi asistente/ })).toBeVisible()
    await expect(page.locator('.subject img')).toHaveJSProperty('complete', true)
    await expect(page.locator('.subject img')).not.toHaveJSProperty('naturalWidth', 0)
    await fits(page)
    if (scenario === 'academia') {
      await expect(card(page, 1)).toContainText('4 de 6 plazas ocupadas')
      await expect(card(page, 1).locator('.day')).toHaveText('Viernes')
      await expect(card(page, 1).locator('.hours')).toHaveText('18:00 – 19:00')
    } else {
      await expect(card(page, 1).locator('.day')).toHaveText(['Jueves', 'Viernes', 'Sábado'])
      await expect(card(page, 1).locator('.hours')).toHaveText(['18:00 – 18:45', '17:00 – 17:45', '10:00 – 10:45'])
    }
    await page.screenshot({ path: info.outputPath(scenario + '.png'), fullPage: true, animations: 'disabled' })
    expect(calls.sort()).toEqual(['/api/capabilities', '/api/cases/' + scenario, '/api/session'])
    expect(errors).toEqual([])
  })
}

test('teclado, aforo, selección, revisión y decisión persistente', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, 'academia')
  await fits(page)
  await adjust(page).focus()
  await page.keyboard.press('Enter')
  await expect(propose(page)).toBeDisabled()
  await page.getByRole('radio', { name: '6', exact: true }).press('ArrowRight')
  await expect(page.getByRole('radio', { name: '7', exact: true })).toBeChecked()
  await fits(page)
  await propose(page).press('Enter')
  const thursday = card(page, 2).getByRole('radio', { name: /jueves/i })
  const friday = card(page, 2).getByRole('radio', { name: /viernes/i })
  await expect(thursday).toBeChecked()
  await expect(card(page, 2)).toContainText('6 de 7 plazas ocupadas')
  await thursday.press('ArrowDown')
  await expect(friday).toBeChecked()
  await fits(page)
  await page.keyboard.press('Tab')
  await expect(review(page)).toBeFocused()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Revisar propuesta 2' })
  await expect(dialog.locator('.day')).toHaveText('Viernes')
  await fits(page)
  await page.keyboard.press('Escape')
  await expect(review(page)).toBeFocused()
  await friday.press('ArrowUp')
  await review(page).press('Enter')
  await expect(dialog.locator('.day')).toHaveText('Jueves')
  await dialog.getByRole('button', { name: 'Confirmar reserva' }).press('Enter')
  await expect(card(page, 2)).toContainText('Reserva confirmada')
  await expect(card(page, 2)).toContainText('7 de 7 plazas ocupadas')
  await page.reload()
  await expect(card(page, 2)).toContainText('Reserva confirmada')
  await expect(adjust(page)).toHaveCount(0)
  await expect(review(page)).toHaveCount(0)
})

test('la agenda conserva restricciones, gestiona la falta de huecos y permite descartar', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, 'agenda')
  const changes: unknown[] = []
  page.on('request', request => {
    if (request.url().endsWith('/propose')) changes.push(request.postDataJSON())
  })
  await adjust(page).click()
  const saturday = page.getByRole('checkbox', { name: 'Sábado' })
  await saturday.check()
  await fits(page)
  await propose(page).click()
  await expect(card(page, 2).locator('.day')).toHaveText(['Jueves', 'Viernes', 'Domingo'])
  await adjust(page).click()
  await expect(saturday).toBeChecked()
  await page.getByLabel('Hasta').fill('08:00')
  await expect(propose(page)).toBeDisabled()
  await page.getByLabel('Hasta').fill('18:00')
  await propose(page).click()
  await expect(card(page, 3).locator('.day')).toHaveText(['Viernes', 'Domingo', 'Lunes'])
  await adjust(page).click()
  await page.getByLabel('Desde').fill('17:45')
  await propose(page).click()
  await expect(card(page, 4)).toContainText('Sin disponibilidad')
  await expect(review(page)).toHaveCount(0)
  await adjust(page).click()
  await page.getByLabel('Desde').fill('09:00')
  await saturday.uncheck()
  await propose(page).click()
  await expect(card(page, 5).locator('.day')).toHaveText(['Viernes', 'Sábado', 'Domingo'])
  expect(changes).toEqual([
    { version: 1, change: { scenario: 'agenda', excludeDays: ['sábado'] } },
    { version: 2, change: { scenario: 'agenda', end: '18:00' } },
    { version: 3, change: { scenario: 'agenda', start: '17:45' } },
    { version: 4, change: { scenario: 'agenda', start: '09:00', includeDays: ['sábado'] } },
  ])
  await review(page).click()
  await fits(page)
  await page.getByRole('button', { name: 'Descartar propuesta' }).click()
  await expect(card(page, 5)).toContainText('Propuesta descartada')
  await page.getByRole('link', { name: 'Academia' }).click()
  await expect(card(page, 1)).toContainText('4 de 6 plazas ocupadas')
  await page.goBack()
  await expect(card(page, 5)).toContainText('Propuesta descartada')
  await expect(review(page)).toHaveCount(0)
})

test('una decisión obsoleta en otra pestaña exige una nueva revisión', async ({ page, context }) => {
  await open(page, 'academia')
  const other = await context.newPage()
  await open(other, 'academia')
  await review(page).click()
  await adjust(other).click()
  await other.getByRole('radio', { name: '7', exact: true }).check()
  await propose(other).click()
  await expect(card(other, 2)).toBeVisible()
  const decisions: unknown[] = []
  page.on('request', request => {
    if (request.url().endsWith('/decide')) decisions.push(request.postDataJSON())
  })
  await page.getByRole('button', { name: 'Confirmar reserva' }).click()
  await expect(page.getByRole('alert')).toContainText('La propuesta ha cambiado')
  await expect(card(page, 2).getByRole('radio', { name: /jueves/i })).toBeChecked()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(decisions).toEqual([{ version: 1, optionId: 'viernes', action: 'confirm' }])
})

test('ejemplo público, permisos y actualización explícita tras usar el asistente', async ({ page }) => {
  await open(page, 'agenda')
  await page.getByRole('button', { name: /Usar mi asistente/ }).click()
  const help = page.getByRole('dialog')
  await expect(help).toContainText('No has compartido ningún caso')
  await expect(help.getByLabel('dirección del ejemplo', { exact: true }))
    .toHaveValue(new URL('/mcp/example', page.url()).href)
  await expect(help.getByLabel('dirección para vincular', { exact: true })).toHaveCount(0)
  await help.getByRole('button', { name: 'Copiar dirección del ejemplo' }).click()
  await expect(help.locator('#feedback')).toHaveText(/Dirección copiada|Copia la dirección seleccionada/)
  await fits(page)
  const updated = page.waitForResponse('**/api/cases/agenda')
  await help.getByRole('button', { name: 'Actualizar caso' }).click()
  expect((await updated).status()).toBe(200)
  await expect(help).toHaveCount(0)
  await expect(card(page, 1)).toBeVisible()
})
