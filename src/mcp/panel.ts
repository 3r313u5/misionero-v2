import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

// El paquete publicado incluye el módulo de navegador completo. Lo insertamos en
// el mismo módulo que la vista, sin CDN, eval, URL de datos ni compilación en destino.
const sdk = readFileSync(new URL(import.meta.resolve('@modelcontextprotocol/ext-apps/app-with-deps')), 'utf8')
  .replace(/\r\n?/g, '\n')
const appSymbol = sdk.match(/\b([\w$]+) as App[,}]/)?.[1]
if (!appSymbol || /<\/script/i.test(sdk)) throw new Error('Paquete de MCP Apps incompatible.')

const css = `
:root{font:15px/1.45 system-ui;color-scheme:dark;background:#081729;color:#f4f8ff}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0}main{max-width:45rem;margin:auto;padding:clamp(.8rem,3vw,1.3rem)}
header,footer,.row{display:flex;align-items:center;gap:.65rem;flex-wrap:wrap}
header{font-weight:680;letter-spacing:-.02em}header b{font-size:1.15rem;display:grid;place-items:center;
background:#84edcb;color:#09192b;border-radius:.65rem;width:2.2rem;height:2.2rem}
#mode{font-size:.82rem;color:#91f5d6;margin-left:auto}
h1{font-size:1.6rem;letter-spacing:-.035em;margin:.9rem 0 .1rem}h2{font-size:1rem;margin:.9rem 0 .45rem}
p{margin:.36rem 0}#state{color:#ffcb84;font-weight:620}#version,#note,small{color:#b6c8de;font-size:.87rem}
ul{list-style:none;padding:0;margin:0;display:grid;gap:.44rem}
li,details{padding:.68rem .82rem;border-radius:.7rem;border:1px solid #2e465d;background:#11263d}
li strong,li small{display:block}details{margin-top:.7rem}summary{cursor:pointer;color:#a6f7dc;font-weight:650}
label{display:grid;flex:1;gap:.3rem;min-width:7rem;font-size:.87rem}
form .row,fieldset{margin:.6rem 0}fieldset{border:0;padding:0}legend{font-size:.87rem}
#days label{display:inline-flex;align-items:center;min-width:0;margin-right:.65rem;padding:.3rem 0}
input,select,textarea,button,a{font:inherit;border:1px solid #496481;border-radius:.57rem;padding:.55rem .68rem;
background:#0b1c2f;color:inherit;min-width:0}input[type=checkbox]{accent-color:#84edcb;margin:0}
textarea{width:100%;resize:vertical;overflow-wrap:anywhere;scroll-margin:.5rem}
button,a{font-weight:650;cursor:pointer;text-decoration:none;text-align:center}
a,button[type=submit]{color:#09192b;background:#84edcb;border-color:transparent}
button:hover,a:hover{border-color:white}button:disabled{opacity:.6;cursor:progress}
:focus-visible{outline:3px solid #ffcb84;outline-offset:3px}
footer{margin-top:.85rem}footer a{flex:auto}#notice{color:#ffcb84}#notice:empty{margin:0}
@media(max-width:360px){footer>*{width:100%}#mode{margin-left:0}label{min-width:6rem}}
`

const body = `
<main>
<header><b aria-hidden="true">M</b> MisioNero <span id="mode"></span></header>
<section id="case" hidden>
<div class="row"><h1 id="title"></h1><span id="version"></span></div>
<p id="state"></p><p id="summary"></p><p id="note"></p>
<h2>Propuestas</h2><ul id="options"></ul>
<details id="editor" hidden><summary>Proponer cambios</summary>
<form>
<div id="academy" class="row">
<label>Preferencia<select name="day"><option value="jueves">Jueves</option><option value="viernes">Viernes</option></select></label>
<label>Aforo del jueves<select name="capacity"><option>6</option><option>7</option></select></label>
</div>
<div id="agenda">
<div class="row">
<label>Huecos<input name="count" type="number" min="1" max="5" required></label>
<label>Minutos<input name="minutes" type="number" min="15" max="120" step="15" required></label>
</div><div class="row">
<label>Desde<input name="start" type="time" required></label>
<label>Hasta<input name="end" type="time" required></label>
</div>
<fieldset id="days"><legend>Excluir días</legend></fieldset>
</div>
<button type="submit">Enviar propuesta</button>
<small>La decisión se toma en la web.</small>
</form>
</details>
<footer><button id="refresh" type="button">Actualizar</button>
<a id="review" target="_blank" rel="noopener noreferrer"></a></footer>
</section>
<p id="notice" role="status">Esperando el caso del asistente…</p>
<textarea id="address" aria-label="Dirección del caso" aria-describedby="notice" rows="2" readonly hidden></textarea>
</main>`

const controller = `
const app = new App({ name: 'MisioNero', version: '0.1.0' }, {}, { autoResize: true })
const byId = id => document.getElementById(id)
const form = document.querySelector('form')
const notice = byId('notice')
const refresh = byId('refresh')
const review = byId('review')
const address = byId('address')
const editor = byId('editor')
const days = ['lunes','martes','miércoles','jueves','viernes','sábado','domingo']
let current, busy = false, generation = 0
for (const day of days) {
  const box = document.createElement('input')
  box.type = 'checkbox'
  box.name = 'excluded'
  box.value = day
  const label = document.createElement('label')
  label.append(box, day)
  byId('days').append(label)
}
function render(result) {
  const data = result.structuredContent
  if (result.isError || !data || data.example !== example || !['academia','agenda'].includes(data.scenario)) {
    editor.hidden = true
    notice.textContent = result.isError && result.content?.[0]?.type === 'text' ?
      result.content[0].text : 'No se ha podido abrir el caso. Consulta la respuesta del asistente.'
    return
  }
  if (current && data.scenario === current.scenario && data.version < current.version) return
  current = data
  byId('mode').textContent = data.mode
  byId('title').textContent = data.title
  byId('version').textContent = 'Versión ' + data.version
  byId('state').textContent = data.status
  byId('summary').textContent = data.summary
  byId('note').textContent = data.note || ''
  const list = byId('options')
  list.replaceChildren()
  for (const item of data.proposals) {
    const row = document.createElement('li')
    const label = document.createElement('strong')
    label.textContent = item.label
    const detail = document.createElement('small')
    detail.textContent = item.detail
    row.append(label, detail)
    list.append(row)
  }
  list.previousElementSibling.hidden = !data.proposals.length
  review.href = origin + '/?scenario=' + data.scenario
  review.textContent = data.action
  address.hidden = true
  byId('case').hidden = false
  editor.hidden = example || !data.canPropose || !!data.decision
  editor.open = false
  if (!editor.hidden) {
    const academy = data.scenario === 'academia'
    byId('academy').hidden = !academy
    byId('agenda').hidden = academy
    for (const input of form.querySelectorAll('input,select')) {
      input.disabled = !!input.closest('[hidden]')
      if (input.disabled) continue
      if (input.type === 'checkbox') input.checked = data.rules.excludedDays.includes(input.value)
      else input.value = data.rules[input.name]
    }
  }
  notice.textContent = ''
}
function failed() {
  editor.hidden = true
  notice.textContent = 'No se pudo completar la operación. Actualiza para comprobar el estado o revisa la conexión.'
}
async function call(name, args) {
  if (busy) return
  const revision = ++generation
  busy = true
  refresh.disabled = form.querySelector('button').disabled = true
  notice.textContent = 'Actualizando…'
  try {
    const result = await app.callServerTool({ name, arguments: args })
    if (revision !== generation) return
    render(result)
    if (!result.isError) {
      notice.textContent = 'Caso actualizado. ' + current.status + '.'
    }
  } catch {
    if (revision === generation) failed()
  } finally {
    busy = false
    refresh.disabled = form.querySelector('button').disabled = false
    if (revision === generation) refresh.focus()
  }
}
refresh.onclick = () => example ? call('ver_ejemplo', { scenario: current.scenario }) : call('ver_caso', {})
review.onclick = async event => {
  event.preventDefault()
  if (app.getHostCapabilities()?.openLinks) {
    const revision = generation
    try {
      const result = await app.openLink({ url: review.href })
      if (!result.isError) return
    } catch {
      // Si falla la comunicación, se ofrece la misma salida que ante un rechazo.
    }
    if (revision !== generation) return
  }
  notice.textContent = 'Abre esta dirección o el enlace de la respuesta ' +
    (example ? 'en tu navegador.' : 'en el navegador donde autorizaste el caso.')
  address.value = review.href
  address.hidden = false
  address.focus()
  address.select()
  address.scrollIntoView({ block: 'nearest' })
}
// Un iframe aislado sin allow-forms bloquea el envío antes de emitir submit. El clic, también
// el que genera Intro en un campo, siempre llega. Se valida aquí y se evita el envío nativo.
form.querySelector('button').onclick = event => {
  event.preventDefault()
  if (busy || example || editor.hidden || !current.canPropose || !form.reportValidity()) return
  const values = new FormData(form)
  const { rules, version, scenario } = current
  const change = { scenario }
  for (const field of ['day','capacity','count','minutes','start','end']) {
    if (!values.has(field)) continue
    const value = typeof rules[field] === 'number' ? Number(values.get(field)) : values.get(field)
    if (value !== rules[field]) change[field] = value
  }
  if (scenario === 'agenda') {
    if (values.get('start') >= values.get('end')) {
      notice.textContent = 'La hora de inicio debe ser anterior a la de fin.'
      return
    }
    const selected = values.getAll('excluded')
    const added = selected.filter(day => !rules.excludedDays.includes(day))
    const removed = rules.excludedDays.filter(day => !selected.includes(day))
    if (added.length) change.excludeDays = added
    if (removed.length) change.includeDays = removed
  }
  if (Object.keys(change).length === 1) {
    notice.textContent = 'Cambia al menos una preferencia para enviar una propuesta.'
    return
  }
  call('proponer_cambio', { version, change })
}
app.ontoolresult = result => { generation++; render(result) }
app.connect().catch(failed)
`

function hash(text: string) {
  return "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"
}

export function panel(origin: string, example: boolean) {
  const script = sdk + '\n;((App, origin, example) => {\n' + controller +
    '\n})(' + appSymbol + ',' + JSON.stringify(origin) + ',' + example + ')'
  const policy = `default-src 'none'; script-src ${hash(script)}; style-src ${hash(css)}; base-uri 'none'; form-action 'none'`
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>MisioNero</title>
<style>${css}</style></head><body>${body}<script type="module">${script}</script></body></html>`
}
