import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import {
  registerAppResource, registerAppTool, RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import { DomainError } from '../contracts/index.ts'
import type { CaseView, Mcp, Scenario } from '../contracts/index.ts'

const days = z.array(z.enum(['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'])).min(1).max(7)
const hour = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const proposal = z.strictObject({
  version: z.number().int().positive(),
  change: z.discriminatedUnion('scenario', [
    z.strictObject({
      scenario: z.literal('academia'), day: z.enum(['jueves', 'viernes']).optional(),
      capacity: z.union([z.literal(6), z.literal(7)]).optional(),
    }),
    z.strictObject({
      scenario: z.literal('agenda'), count: z.number().int().min(1).max(5).optional(),
      minutes: z.number().int().min(15).max(120).multipleOf(15).optional(),
      start: hour.optional(), end: hour.optional(),
      excludeDays: days.optional(), includeDays: days.optional(),
    }),
  ]).refine(change => Object.keys(change).length > 1),
})

type Channel = { example: true } | {
  example: false
  grantId: string
  scenario: Scenario
  canPropose: boolean
  expiresAt: number
}

function present(view: CaseView, channel: Channel, origin: string): CallToolResult {
  const { scenario, source, version, rules, options, decision } = view
  if (!channel.example && channel.scenario !== scenario) throw new DomainError('FORBIDDEN')
  const canPropose = !channel.example && channel.canPropose && !decision
  const mode = channel.example ? 'Ejemplo ficticio · Solo lectura' :
    canPropose ? 'Caso vinculado · Lectura y propuestas' : 'Caso vinculado · Solo lectura'
  const title = scenario === 'academia' ? 'Academia' : 'Agenda'
  const summary = rules.scenario === 'academia' ?
    `Preferencia por el ${rules.day}. Aforo del jueves de ${rules.capacity} plazas.` :
    `${rules.count === 1 ? '1 hueco' : rules.count + ' huecos'} de ${rules.minutes} min entre ${rules.start} y ${rules.end}. ` +
      (rules.excludedDays.length ? 'Días excluidos · ' + rules.excludedDays.join(', ') : 'Sin días excluidos.')
  const chosen = options.find(option => option.id === decision?.optionId)
  const status = decision ? (decision.action === 'confirm' ? 'Confirmado' : 'Descartado') +
    ' en la web · ' + chosen?.label : options.length ? 'Pendiente de revisión' : 'Sin opciones disponibles'
  const proposals = options.map(option => {
    const occupancy = option.capacity ? ` · ${option.occupied} de ${option.capacity} plazas ocupadas` : ''
    return {
      label: option.label + occupancy,
      detail: option.slots.map(slot => `${slot.day} ${slot.start}–${slot.end}`).join(' · '),
    }
  })
  const note = view.roles.find(role => role.id === (decision ? 'registro' : 'revision'))?.detail
  const url = origin + '/?scenario=' + scenario
  const action = channel.example ? 'Abrir un caso propio en la web' : 'Revisar el caso en la web'
  const text = [
    mode, `${title} · Versión ${version} · ${status}`, summary, note,
    ...proposals.map(item => '• ' + item.label + ' · ' + item.detail),
    canPropose ? 'Puedes proponer correcciones. Solo la web permite confirmar o descartar.' : '',
    `${action} · ${url}`,
  ].filter(Boolean).join('\n')
  // Lista cerrada de campos. La identidad y el historial nunca forman parte del resultado.
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      example: channel.example, mode, canPropose, scenario, title, version, source, status, summary,
      rules, options, decision, proposals, note, action,
    },
  }
}

function failure(error: unknown): CallToolResult {
  const code = error instanceof DomainError ? error.code : undefined
  const text = code === 'VERSION_CONFLICT' ? 'El caso ha cambiado. Actualiza y revisa la nueva versión antes de proponer.' :
    code === 'ALREADY_DECIDED' ? 'Ya hay una decisión en la web. Actualiza para verla.' :
    code === 'INVALID_INPUT' ? 'Revisa los cambios y vuelve a intentarlo.' :
    code === 'FORBIDDEN' || code === 'SESSION_EXPIRED' ? 'Acceso no disponible. Revisa la conexión en la web.' :
    'No se ha podido consultar el caso. Actualiza para comprobar su estado.'
  return { isError: true, content: [{ type: 'text', text }] }
}

// El transporte sin estado crea este servidor para una única solicitud ya autenticada.
// El panel llega generado y es idéntico para todos los visitantes.
export function createMcpServer(mcp: Mcp, origin: string, panel: string, channel: Channel) {
  const server = new McpServer({ name: 'misionero', version: '0.1.0' })
  const uri = channel.example ? 'ui://misionero/ejemplo.html' : 'ui://misionero/caso.html'
  const ui = {
    prefersBorder: true,
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
  }
  registerAppResource(server, 'MisioNero', uri, { _meta: { ui } }, async () => ({
    contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: panel, _meta: { ui } }],
  }))

  function tool(write: boolean) {
    const permissions = write ? ['case:read', 'case:propose'] : ['case:read']
    return {
      _meta: {
        ui: { resourceUri: uri },
        securitySchemes: channel.example ? [{ type: 'noauth' }] : [{ type: 'oauth2', scopes: permissions }],
      },
      annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false, idempotentHint: !write },
    }
  }
  async function run(load: () => CaseView | Promise<CaseView>) {
    try {
      if (!channel.example && Date.now() >= channel.expiresAt) throw new DomainError('FORBIDDEN')
      return present(await load(), channel, origin)
    } catch (error) {
      return failure(error)
    }
  }

  if (channel.example) {
    registerAppTool(server, 'ver_ejemplo', {
      ...tool(false), title: 'Ver ejemplo ficticio',
      description: 'Consulta un ejemplo público de solo lectura, aislado de los casos vinculados.',
      inputSchema: z.strictObject({ scenario: z.enum(['academia', 'agenda']) }),
    }, ({ scenario }) => run(() => mcp.example(scenario)))
    return server
  }

  registerAppTool(server, 'ver_caso', {
    ...tool(false), title: 'Ver mi caso',
    description: 'Muestra el único caso autorizado, sus reglas, versión, propuestas y decisión.',
    inputSchema: z.strictObject({}),
  }, () => run(() => mcp.read(channel.grantId)))
  if (channel.canPropose) {
    registerAppTool(server, 'proponer_cambio', {
      ...tool(true), title: 'Proponer un cambio',
      description: 'Envía solo las correcciones del caso y su versión actual. El aforo corresponde al jueves. ' +
        'Ante un conflicto actualiza el caso y revisa la nueva versión. Solo la web permite decidir.',
      inputSchema: proposal,
    }, input => run(() => {
      if (input.change.scenario !== channel.scenario) throw new DomainError('FORBIDDEN')
      return mcp.propose(channel.grantId, input)
    }))
  }
  return server
}
