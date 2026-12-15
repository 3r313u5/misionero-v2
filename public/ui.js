// area: canales
export const byId = id => document.getElementById(id)

// Los textos de la API se añaden siempre como nodos de texto.
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== false && value != null) node.setAttribute(key, value)
  }
  node.append(...children.filter(child => child != null))
  return node
}

export function icon(name, classes = '') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.setAttribute('class', 'icon ' + classes)
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '/icons.svg#' + name)
  svg.append(use)
  return svg
}

export function button(style, onClick, ...children) {
  const node = el('button', { type: 'button', class: style }, ...children)
  node.addEventListener('click', onClick)
  return node
}

export const p = (text, style = '') => el('p', { class: style }, text)
export const capital = text => text[0].toLocaleUpperCase('es') + text.slice(1)
export const date = time => new Intl.DateTimeFormat('es-ES', {
  dateStyle: 'medium', timeStyle: 'short',
}).format(time)

const dialog = document.querySelector('dialog')
byId('close').addEventListener('click', () => dialog.close())
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    byId('content').replaceChildren()
    byId('feedback').replaceChildren()
  }
})

export function showDialog(title, ...nodes) {
  byId('modal-title').textContent = title
  byId('content').replaceChildren(...nodes)
  byId('feedback').replaceChildren()
  dialog.showModal()
  dialog.scrollTop = 0
}

export function closeDialog() {
  if (dialog.open) dialog.close()
}

/**
 * @param {string} path
 * @param {{method?: string, data?: object, csrf?: string, signal?: AbortSignal}} options
 */
export async function request(path, options = {}) {
  const { method = 'GET', data, csrf, signal } = options
  const headers = { Accept: 'application/json' }
  if (data) headers['Content-Type'] = 'application/json'
  if (csrf) headers['X-CSRF-Token'] = csrf
  const timeout = AbortSignal.timeout(path.endsWith('/chat') ? 60000 : 15000)
  const response = await fetch('/api/' + path, {
    method, headers, body: JSON.stringify(data), credentials: 'same-origin',
    mode: 'same-origin', cache: 'no-store', redirect: 'error',
    // Las escrituras necesitan Origin. Con no-referrer y modo same-origin puede ser null.
    referrerPolicy: method === 'GET' ? 'no-referrer' : 'strict-origin',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (response.status === 204) return
  const result = await response.json()
  if (!response.ok) throw new Error(result.error?.code || 'ERROR')
  return result
}
