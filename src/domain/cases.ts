import type {
  AcademyDay, CaseState, CaseView, Decision, Option, Proposal, Role, Rules, Scenario, Slot,
} from '../contracts/index.ts'
import { checkedRules, correct, defaults } from './rules.ts'
import type { Policy } from './rules.ts'
import { fields, isScenario, isText, isVersion, requireThat } from './validation.ts'

// Siete días ficticios a partir del jueves. Un hueco por día como máximo.
const availability: Slot[] = [
  { day: 'jueves', start: '18:00', end: '20:00' },
  { day: 'viernes', start: '17:00', end: '20:00' },
  { day: 'sábado', start: '10:00', end: '13:00' },
  { day: 'domingo', start: '09:00', end: '12:00' },
  { day: 'lunes', start: '15:00', end: '19:00' },
  { day: 'martes', start: '16:00', end: '19:00' },
  { day: 'miércoles', start: '11:00', end: '14:00' },
]

function minutes(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}

function format(time: number): string {
  return String(Math.floor(time / 60)).padStart(2, '0') + ':' + String(time % 60).padStart(2, '0')
}

function optionsFor(rules: Rules, policy?: Policy): Option[] {
  if (rules.scenario === 'academia') {
    const days: AcademyDay[] = rules.day === 'jueves' ? ['jueves', 'viernes'] : ['viernes', 'jueves']
    const options: Option[] = []
    for (const day of days) {
      const capacity = day === 'jueves' ? rules.capacity : 6
      const occupied = day === 'jueves' ? 6 : 4
      if (occupied >= capacity || (policy && capacity > policy.revision.maxCapacity)) continue
      const slot = { day, start: '18:00', end: '19:00' }
      options.push({ id: day, label: `Clase del ${day} a las ${slot.start}`, slots: [slot], capacity, occupied })
    }
    return options
  }
  if (policy && rules.count > policy.planificacion.maxCount) return []
  const slots: Slot[] = []
  for (const window of availability) {
    if (rules.excludedDays.includes(window.day)) continue
    const start = Math.max(minutes(window.start), minutes(rules.start))
    const end = start + rules.minutes
    if (end > Math.min(minutes(window.end), minutes(rules.end))) continue
    slots.push({ day: window.day, start: format(start), end: format(end) })
    if (slots.length === rules.count) {
      const label = rules.count === 1 ? '1 hueco' : `${rules.count} huecos`
      return [{ id: 'plan', label: `${label} de ${rules.minutes} minutos`, slots }]
    }
  }
  return []
}

function rolesFor(state: CaseState, options: Option[], policy: Policy): Role[] {
  const { rules, decision } = state
  const academy = rules.scenario === 'academia'
  const plan = academy
    ? `Busca primero plaza el ${rules.day} y comprueba la otra clase.`
    : `Busca hasta ${policy.planificacion.maxCount} huecos, uno por día, desde el jueves.`
  const review = academy
    ? `Antes de reservar hay 6 de ${rules.capacity} plazas ocupadas el jueves y 4 de 6 el viernes. El jueves admite hasta ${policy.revision.maxCapacity}.`
    : options.length
      ? 'Todos los huecos respetan la duración, el horario y los días permitidos.'
      : 'Faltan huecos para completar el plan. Puedes ampliar el horario o reducir el número de huecos.'
  let record = 'Solo registra lo que confirmes o descartes en la web.'
  if (decision?.action === 'discard') record = 'Opción descartada sin efectuar ninguna reserva.'
  if (decision?.action === 'confirm') record = academy
    ? `Una reserva ficticia para el ${decision.optionId}.`
    : 'Plan confirmado en la demostración. Tu calendario no ha cambiado.'
  return [
    { id: 'recepcion', label: 'Recepción',
      detail: `Recoge correcciones y conserva las demás preferencias. Hasta ${policy.recepcion.maxText} caracteres por mensaje.` },
    { id: 'planificacion', label: 'Planificación', detail: plan },
    { id: 'revision', label: 'Revisión', detail: review },
    { id: 'registro', label: 'Registro', detail: record },
  ]
}

function validateDecision(input: Decision) {
  fields(input, ['version', 'optionId', 'action'])
  requireThat(isVersion(input.version) && isText(input.optionId, 32))
  requireThat(input.action === 'confirm' || input.action === 'discard')
}

export function load(scenario: Scenario, saved: CaseState | null): CaseState {
  requireThat(isScenario(scenario))
  if (saved === null) return { version: 1, source: 'initial', rules: defaults(scenario), decision: null }
  const { version, source, decision } = saved
  requireThat(isVersion(version) && saved.rules?.scenario === scenario)
  requireThat(source === 'initial' || source === 'web' || source === 'mcp' || source === 'ai')
  const rules = checkedRules(saved.rules)
  if (decision !== null) {
    validateDecision(decision)
    requireThat(decision.version === version && optionsFor(rules).some(option => option.id === decision.optionId))
  }
  return { version, source, rules, decision: decision && { ...decision } }
}

export function view(state: CaseState, policy: Policy): CaseView {
  const { rules, decision, source, version } = state
  // La ocupación se deriva de la única decisión. Nunca se incrementa una fila aparte.
  const options = optionsFor(rules, decision ? undefined : policy)
  if (decision?.action === 'confirm') {
    const chosen = options.find(option => option.id === decision.optionId)
    if (chosen && chosen.occupied !== undefined) chosen.occupied += 1
  }
  return { scenario: rules.scenario, rules, decision, source, version, options, roles: rolesFor(state, options, policy) }
}

export function checkOpen(state: CaseState, version: number) {
  requireThat(isVersion(version))
  requireThat(state.version === version, 'VERSION_CONFLICT')
  requireThat(!state.decision, 'ALREADY_DECIDED')
}

export function propose(state: CaseState, proposal: Proposal, source: 'web' | 'ai' | 'mcp', policy: Policy): CaseState {
  fields(proposal, ['version', 'change'])
  checkOpen(state, proposal.version)
  const rules = correct(state.rules, proposal.change, policy)
  if (rules === state.rules) return state
  requireThat(Number.isSafeInteger(state.version + 1))
  return { version: state.version + 1, source, rules, decision: null }
}

export function decide(state: CaseState, input: Decision, policy: Policy): CaseState {
  validateDecision(input)
  requireThat(state.version === input.version, 'VERSION_CONFLICT')
  if (state.decision) {
    const same = state.decision.action === input.action && state.decision.optionId === input.optionId
    requireThat(same, 'ALREADY_DECIDED')
    return state
  }
  requireThat(optionsFor(state.rules, policy).some(option => option.id === input.optionId), 'OPTION_UNAVAILABLE')
  return { ...state, decision: { ...input } }
}
