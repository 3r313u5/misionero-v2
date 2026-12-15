import type { Response } from 'express'

export function showConsent(res: Response, request: string, name: string, host: string, propose: boolean) {
  // request es base64url. El nombre y el host proceden del registro validado.
  res.set('Referrer-Policy', 'strict-origin')
  res.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
  res.type('html').send(`<!doctype html>
<html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conectar un caso · MisioNero</title><link rel="stylesheet" href="/oauth/consent.css">
<main><header><b>M</b> MisioNero</header><h1>Conecta un solo caso</h1>
<p><strong>${name}</strong> solicita leer las reglas, las propuestas y la decisión de un caso ficticio
de este navegador. Volverás a <strong>${host}</strong>.</p>
<p>No compartimos el chat ni otros casos. Solo podrás confirmar o descartar en la web.</p>
<form data-request="${request}" autocomplete="off">
<fieldset disabled><legend>Elige qué compartir</legend>
<label><input required type="radio" name="scenario" value="academia"> Academia · plazas y aforo</label>
<label><input required type="radio" name="scenario" value="agenda"> Agenda · huecos disponibles</label>
${propose ? '<label><input type="checkbox" name="propose"> Permitir también proponer cambios</label>' : ''}
</fieldset>
<p>El acceso dura como máximo 30 minutos. Puedes desconectar desde la web. Lo que ya haya
recibido el asistente se rige por tu cuenta.</p>
<button type="submit" disabled>Autorizar el caso elegido</button>
<button type="button" disabled>Cancelar</button>
</form>
<p id="notice" role="status">Comprobando la sesión de invitado…</p>
<noscript>Activa JavaScript para conectar el caso.</noscript>
</main><script src="/oauth/consent.js" defer></script></html>`)
}

export const consentCss = `
:root{color-scheme:dark;font:100%/1.5 system-ui;background:#081628;color:#f5f9ff}
main{max-width:31rem;margin:5vh auto;padding:1.4rem;background:#11263d;border-radius:1rem}
header,strong,legend{color:#8bf4d2}b,button{background:#8bf4d2;color:#081628;border-radius:.6rem;font-weight:720}
b{padding:.35rem .65rem;margin-right:.45rem}h1{font-size:1.6rem}
fieldset{border:1px solid #536a84;border-radius:.7rem}label{display:block;padding:.6rem 0;cursor:pointer}
input{accent-color:#8bf4d2}button{font-size:1rem;padding:.7rem;margin:0 .5rem .4rem 0;border:0;cursor:pointer}
button[type=button]{color:white;background:#32506c}button:disabled{opacity:.55}
:focus-visible{outline:3px solid #ffc878;outline-offset:3px}#notice{color:#ffc878;margin-bottom:0}
`

export const consentScript = `
const form = document.querySelector('form')
const notice = document.querySelector('#notice')
const controls = form.querySelectorAll('fieldset,button')
const state = new URLSearchParams(location.search).get('state')
history.replaceState(null, '', location.pathname)
function lock(disabled) {
  controls.forEach(control => { control.disabled = disabled })
}
async function post(path, body, csrf) {
  const headers = { 'Content-Type': 'application/json' }
  if (csrf) headers['X-CSRF-Token'] = csrf
  const response = await fetch(path, {
    method: 'POST', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    headers, body: JSON.stringify(body)
  })
  if (!response.ok) throw new Error()
  return response.json()
}
function failed() {
  lock(true)
  notice.textContent = 'No se ha podido completar la conexión. Iníciala de nuevo desde el asistente.'
}
async function start() {
  const { csrf } = await post('/api/session', {})
  const { ticket } = await post('/oauth/bind', { request: form.dataset.request }, csrf)
  delete form.dataset.request
  let sent = false
  async function finish(action) {
    if (sent) return
    sent = true
    const values = new FormData(form)
    lock(true)
    const choice = action === 'deny' ? { action } : {
      action, scenario: values.get('scenario'), propose: values.has('propose')
    }
    const result = await post('/oauth/consent', { ticket, state, ...choice }, csrf)
    location.replace(result.redirect)
  }
  form.onsubmit = event => {
    event.preventDefault()
    finish('allow').catch(failed)
  }
  form.querySelector('[type=button]').onclick = () => finish('deny').catch(failed)
  notice.textContent = ''
  lock(false)
}
start().catch(failed)
`
