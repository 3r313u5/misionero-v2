// area: canales
import { byId, button, capital, date, el, icon, p, request, showDialog } from './ui.js'

function address(label, endpoint) {
  const url = new URL(endpoint, location.origin).href
  const input = el('input', { readonly: true, 'aria-label': label, value: url })
  const copy = button('secondary', async () => {
    try {
      await navigator.clipboard.writeText(url)
      if (copy.isConnected) byId('feedback').textContent = 'Dirección copiada.'
    } catch {
      if (!input.isConnected) return
      input.select()
      byId('feedback').textContent = 'Copia la dirección seleccionada con el menú del dispositivo o el teclado.'
    }
  }, icon('copy'), 'Copiar')
  copy.setAttribute('aria-label', 'Copiar ' + label)
  return el('div', { class: 'url' }, input, copy)
}

function grantRow(grant, csrf, expired) {
  const permissions = grant.scopes.includes('case:propose') ? 'Lectura y propuestas' : 'Solo lectura'
  const state = p('', 'note')
  const item = el('li', {}, el('strong', {}, capital(grant.scenario) + ' · ' + grant.clientId),
    p(permissions, 'note'), state)
  if (grant.revokedAt != null) {
    state.textContent = 'Permiso revocado'
  } else if (grant.expiresAt <= Date.now()) {
    state.textContent = 'Permiso caducado'
  } else {
    state.textContent = 'Caduca el ' + date(grant.expiresAt)
    const revoke = button('secondary', async () => {
      revoke.disabled = true
      try {
        await request('grants/' + encodeURIComponent(grant.id), { method: 'DELETE', csrf })
        revoke.remove()
        state.textContent = 'Permiso revocado'
        if (item.isConnected) byId('feedback').textContent = 'Se ha revocado el acceso a ' + capital(grant.scenario) + '.'
      } catch (error) {
        if (!item.isConnected) return
        if (error.message === 'SESSION_EXPIRED' || error.message === 'FORBIDDEN') return expired()
        state.textContent = 'No se ha podido verificar la revocación. Puedes volver a intentarlo.'
        revoke.disabled = false
      }
    }, 'Revocar acceso')
    revoke.setAttribute('aria-label', 'Revocar acceso a ' + capital(grant.scenario) + ' de ' + grant.clientId)
    item.append(revoke)
  }
  return item
}

async function grants(panel, controller, csrf, expired) {
  panel.replaceChildren(p('Consultando permisos…', 'loading'))
  try {
    const data = await request('grants', { signal: controller.signal })
    if (!controller.signal.aborted) {
      panel.replaceChildren(data.grants.length
        ? el('ul', { class: 'grants' }, ...data.grants.map(item => grantRow(item, csrf, expired)))
        : p('No has compartido ningún caso en esta sesión.', 'note'))
    }
  } catch (error) {
    if (controller.signal.aborted) return
    if (error.message === 'SESSION_EXPIRED' || error.message === 'FORBIDDEN') return expired()
    panel.replaceChildren(p('No se han podido consultar los permisos.'),
      button('secondary', () => grants(panel, controller, csrf, expired), 'Reintentar consulta'))
  }
}

function openAssistant(flags, csrf, refresh, expired) {
  const enabled = flags?.mcpExample || flags?.mcpLink
  const examples = flags?.mcpExample
    ? el('section', {}, el('h3', {}, 'Ejemplo público'),
      p('Solo lectura. El asistente ve los ejemplos iniciales sin acceso a tu sesión.'),
      address('dirección del ejemplo', '/mcp/example')) : null
  const link = flags?.mcpLink
    ? el('section', {}, el('h3', {}, 'Vincular un caso'),
      p('Al conectar, elige el caso y revisa los permisos en este navegador. Solo se comparten sus reglas, opciones y decisión. El historial y el otro caso quedan fuera.'),
      address('dirección para vincular', '/mcp'))
    : flags?.mcpExample ? p('La vinculación de casos está desactivada.', 'note') : null
  const panel = el('div', { role: 'status' })
  const description = enabled
    ? 'Si tu cuenta de Claude o ChatGPT admite este conector MCP, añade la dirección en los ajustes del asistente. El panel, el formato de texto y la cuota dependen de tu cuenta.'
    : flags ? 'Los conectores MCP están desactivados. Puedes revisar y revocar permisos anteriores.' :
      'No se ha podido consultar la disponibilidad de los conectores. Puedes revisar los permisos de esta sesión.'
  showDialog(enabled ? 'Usar mi asistente' : 'Asistentes y permisos',
    p(description),
    examples, link,
    el('section', {}, el('h3', {}, 'Permisos de esta sesión'), panel,
      p('Revocar impide nuevos accesos. Lo ya recibido queda sujeto a las condiciones de tu asistente.', 'note')),
    el('section', {}, p('Al volver, actualiza el caso para revisar los cambios. Solo puedes decidir en esta web.'),
      button('primary', refresh, icon('refresh'), 'Actualizar caso')))
  const controller = new AbortController()
  byId('modal').addEventListener('close', () => controller.abort(), { once: true })
  grants(panel, controller, csrf, expired)
}

export function assistant(flags, csrf, refresh, expired) {
  const enabled = flags?.mcpExample || flags?.mcpLink
  const state = flags?.mcpLink ? 'Vincula un caso o gestiona sus permisos' :
    flags?.mcpExample ? 'Ejemplo de solo lectura y permisos' : 'Disponibilidad y permisos'
  const entry = button('assistant', () => openAssistant(flags, csrf, refresh, expired),
    el('img', { alt: '', src: '/asistente.svg', width: 52, height: 44 }),
    el('span', {}, el('strong', {}, enabled ? 'Usar mi asistente' : 'Asistentes y permisos'),
      el('span', {}, 'Claude o ChatGPT · ' + state)),
    icon('next'))
  entry.setAttribute('aria-haspopup', 'dialog')
  return entry
}
