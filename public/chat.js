// area: canales
import { el, icon, p } from './ui.js'

export function conversation(thread, memory, flags, save) {
  const { messages, case: view } = thread
  const chat = el('section', { class: 'chat', 'aria-label': 'Chat web' })
  const head = el('h2', { class: 'eyebrow' }, icon('chat'), 'Chat web')
  if (messages.length) {
    chat.append(head, el('div', { class: 'history', role: 'log', tabindex: 0, 'aria-label': 'Últimos mensajes' },
      ...messages.map(message => el('div', { class: 'message ' + message.role },
        el('strong', {}, message.role === 'user' ? 'Tú' : 'MisioNero'), p(message.text)))))
  }
  if (view.decision) return messages.length ? chat : null
  if (!flags?.ai) {
    chat.append(el('p', { class: 'offline' }, icon('chat'),
      flags ? 'Chat web desactivado' : 'No se ha podido comprobar el estado del chat.'))
    return chat
  }
  if (!messages.length) chat.append(head)
  const prompt = view.scenario === 'academia' ? '¿Y si ampliamos el jueves a 7 plazas?' : 'Excluye el sábado y termina antes de las 18:00.'
  const input = el('textarea', { rows: 2, required: true, maxlength: 1000, 'aria-label': 'Mensaje',
    'aria-describedby': 'privacy', placeholder: prompt })
  input.value = memory.draft
  const consent = el('input', { type: 'checkbox', required: true })
  const send = el('button', { type: 'submit', class: 'primary', disabled: true }, 'Enviar', icon('send'))
  const form = el('form', { class: 'composer' }, input,
    el('p', { id: 'privacy', class: 'note' }, 'Usa solo datos ficticios. Evita contraseñas y datos personales.'),
    el('div', { class: 'row' },
      el('label', {}, consent, 'Acepto enviar este mensaje y los datos del caso a Cloudflare Workers AI.'), send))
  form.addEventListener('input', () => {
    memory.draft = input.value
    send.disabled = !consent.checked || !input.value.trim()
  })
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault()
      form.requestSubmit()
    }
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    const text = input.value.trim()
    if (text && consent.checked) {
      consent.checked = false
      send.disabled = true
      save('chat', { text, consent: true, version: view.version })
    }
  })
  chat.append(form)
  return chat
}
