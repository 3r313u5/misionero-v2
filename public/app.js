// area: canales
import { byId, button, closeDialog, date, el, icon, p, request, showDialog } from './ui.js'
import { conditions, edit, proposal } from './proposal.js'
import { assistant } from './assistant.js'
import { conversation } from './chat.js'

const titles = { academia: 'Recuperar una clase', agenda: 'Preparar una presentación' }
const links = document.querySelector('nav').querySelectorAll('a')
const panel = byId('thread')
const team = byId('team')
const account = /** @type {HTMLButtonElement} */ (byId('session'))
const notice = byId('notice')
const status = byId('status')
const threads = new Map()
const route = () => new URLSearchParams(location.search).get('scenario') === 'agenda' ? 'agenda' : 'academia'

let session
let flags
let active
let reader
let saving = false

function rememberPosition() {
  const log = panel.querySelector('.history')
  if (log) threads.get(active).position = log.scrollTop
}

function announce(text, focus = false) {
  status.textContent = text
  if (focus) byId('caso').focus({ preventScroll: true })
}

function warning(text, retry, label) {
  notice.replaceChildren(icon('warn'), p(text))
  if (retry) notice.append(button('secondary', retry, label))
  notice.tabIndex = -1
  notice.focus()
}

function busy(message) {
  notice.replaceChildren()
  byId('progress')?.remove()
  panel.inert = true
  panel.setAttribute('aria-busy', 'true')
  account.disabled = true
  announce(message)
  panel.before(el('p', { class: 'loading', id: 'progress', 'aria-hidden': 'true' }, message))
}

function ready() {
  byId('progress')?.remove()
  panel.inert = false
  panel.setAttribute('aria-busy', 'false')
  account.disabled = !session
  status.textContent = ''
}

function expired() {
  closeDialog()
  reader?.abort()
  threads.clear()
  session = null
  panel.replaceChildren()
  team.replaceChildren()
  ready()
  warning('Esta sesión ya no es válida. Vuelve a entrar para consultar tus casos.', start, 'Volver a entrar')
}

function heading(view) {
  const adjust = button('secondary adjust', () => edit(view, save), icon('edit'), 'Ajustar')
  adjust.setAttribute('aria-haspopup', 'dialog')
  return el('header', { class: 'case-head' },
    el('div', { class: 'row kicker' },
      el('span', { class: 'eyebrow' }, view.scenario === 'academia' ? 'Academia' : 'Agenda personal'),
      button('quiet refresh', refresh, icon('refresh'), 'Actualizar caso')),
    el('div', { class: 'subject' }, el('h1', {}, titles[view.scenario]),
      el('img', { src: '/' + view.scenario + '.svg', alt: '', width: 162, height: 100 })),
    el('div', { class: 'row conditions' }, p(conditions(view.rules)), view.decision ? null : adjust))
}

function render(memory) {
  const { thread } = memory
  const view = thread.case
  const chat = conversation(thread, memory, flags, save)
  const connector = assistant(flags, session.csrf, refresh, expired)
  const main = [heading(view), proposal(view, save), connector]
  if (chat) main.splice(flags?.ai && !view.decision ? 1 : main.length, 0, chat)
  panel.replaceChildren(...main)
  team.replaceChildren(el('h2', { class: 'eyebrow' }, 'Equipo del caso'),
    el('ul', {}, ...view.roles.map(role => el('li', {},
      el('span', { class: 'avatar' }, icon(role.id)),
      el('div', {}, el('h3', {}, role.label), p(role.detail))))))
  const log = panel.querySelector('.history')
  if (log) log.scrollTop = memory.position ?? log.scrollHeight
}

function setCase(scenario) {
  active = scenario
  document.title = titles[active] + ' · MisioNero'
  for (const link of links) {
    if (link.dataset.case === active) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
}

async function read({ message = '', focus = false, retry = false } = {}) {
  rememberPosition()
  reader?.abort()
  const controller = new AbortController()
  reader = controller
  closeDialog()
  setCase(route())
  const memory = threads.get(active) ?? { draft: '' }
  if (memory.thread) render(memory)
  else {
    panel.replaceChildren()
    team.replaceChildren()
  }
  busy(memory.thread ? 'Actualizando el caso…' : 'Cargando el caso…')
  try {
    const thread = await request('cases/' + active, { signal: controller.signal })
    if (controller.signal.aborted) return
    if (thread.case.scenario !== active) throw new Error('ERROR')
    memory.thread = thread
    threads.set(active, memory)
    render(memory)
    ready()
    if (message) warning(message)
    else announce(titles[active] + '. Propuesta ' + thread.case.version + ' actualizada.', focus)
  } catch (error) {
    if (controller.signal.aborted) return
    if (error.message === 'SESSION_EXPIRED' || error.message === 'FORBIDDEN') return expired()
    ready()
    panel.inert = true
    warning(error.message === 'RATE_LIMITED' ? errors.RATE_LIMITED :
      'No se ha podido actualizar el caso. Comprueba la conexión antes de decidir.',
      () => read({ message, focus: true, retry: true }), retry ? 'Volver a consultar' : 'Reintentar')
  }
}

function refresh() {
  if (!saving) read({ focus: true })
}

const errors = {
  AI_QUOTA: 'Se ha agotado la cuota del chat. Puedes seguir ajustando las condiciones.',
  AI_UNAVAILABLE: 'El chat no está disponible ahora. Puedes ajustar las condiciones o intentarlo más tarde.',
  RATE_LIMITED: 'El servicio está recibiendo demasiadas peticiones. Espera un momento antes de volver a intentarlo.',
  INVALID_INPUT: 'No se han podido aplicar esos datos. Revisa las condiciones antes de volver a intentarlo.',
}
const conflicts = {
  VERSION_CONFLICT: 'La propuesta ha cambiado. Revisa la versión actual antes de decidir.',
  ALREADY_DECIDED: 'Este caso ya tiene una decisión. Se muestra el resultado guardado.',
  OPTION_UNAVAILABLE: 'Esa opción ya no está disponible. Revisa la propuesta actual.',
}

async function save(action, data) {
  if (saving || panel.inert) return
  saving = true
  closeDialog()
  rememberPosition()
  busy(action === 'chat' ? 'Esperando respuesta…' : 'Guardando…')
  const memory = threads.get(active)
  try {
    const thread = await request('cases/' + active + '/' + action, {
      method: 'POST', data, csrf: session.csrf,
    })
    if (thread.case.scenario !== active) throw new Error('ERROR')
    if (action === 'chat') {
      memory.draft = ''
      memory.position = null
    }
    memory.thread = thread
    render(memory)
    ready()
    announce(thread.case.decision ? 'Decisión guardada.' : 'Propuesta ' + thread.case.version + ' actualizada.', true)
    if (action === 'chat') panel.querySelector('textarea')?.focus()
    else panel.querySelector('.proposal').scrollIntoView({ block: 'nearest' })
  } catch (error) {
    ready()
    if (error.message === 'SESSION_EXPIRED' || error.message === 'FORBIDDEN') {
      expired()
    } else if (errors[error.message]) {
      warning(errors[error.message])
    } else {
      // Una respuesta perdida puede ocultar un cambio ya guardado. Nunca repetir el POST.
      const message = conflicts[error.message] || 'No se recibió la respuesta. Comprueba el estado actual antes de repetir la acción.'
      await read({ message })
    }
  } finally {
    saving = false
    if (session && route() !== active) read({ focus: true })
  }
}

async function start() {
  setCase(route())
  panel.replaceChildren()
  busy('Abriendo la sesión…')
  try {
    const [guest, capabilities] = await Promise.all([
      request('session', { method: 'POST', data: {} }),
      request('capabilities').catch(() => null),
    ])
    session = guest
    flags = capabilities
    ready()
    read()
  } catch (error) {
    ready()
    warning(error.message === 'RATE_LIMITED' ? errors.RATE_LIMITED :
      'No se ha podido abrir la sesión. Comprueba la conexión y permite las cookies de este sitio.', start, 'Reintentar')
  }
}

account.addEventListener('click', () => showDialog('Sesión de invitado',
  p('Esta sesión dura 24 horas y caduca el ' + date(session.expiresAt) + '. Los dos casos usan datos ficticios.'),
  p('Puedes cambiar de caso sin perder tus propuestas. Las decisiones solo afectan a esta sesión.'),
  button('primary', closeDialog, 'Volver al caso')))

for (const link of links) {
  link.addEventListener('click', event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return
    event.preventDefault()
    if (saving || link.dataset.case === active) return
    history.pushState(null, '', link.href)
    if (session) read({ focus: true })
    else setCase(route())
  })
}

window.addEventListener('popstate', () => {
  if (saving || route() === active) return
  if (session) read({ focus: true })
  else setCase(route())
})

start()
