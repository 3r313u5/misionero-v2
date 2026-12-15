import { MAX_TEXT } from '../contracts/index.ts'
import type { Change, Day, Rules, Scenario } from '../contracts/index.ts'
import { fields, requireThat } from './validation.ts'

export interface Policy {
  recepcion: { maxText: number }
  planificacion: { maxCount: number }
  revision: { maxCapacity: 6 | 7 }
}

export function configure(input: Partial<Policy> = {}): Policy {
  const maxText = input.recepcion?.maxText ?? MAX_TEXT
  const maxCount = input.planificacion?.maxCount ?? 5
  const maxCapacity = input.revision?.maxCapacity ?? 7
  requireThat(Number.isInteger(maxText) && maxText >= 1 && maxText <= MAX_TEXT)
  requireThat(Number.isInteger(maxCount) && maxCount >= 3 && maxCount <= 5)
  requireThat(maxCapacity === 6 || maxCapacity === 7)
  return { recepcion: { maxText }, planificacion: { maxCount }, revision: { maxCapacity } }
}

export function defaults(scenario: Scenario): Rules {
  if (scenario === 'academia') return { scenario, day: 'jueves', capacity: 6 }
  return { scenario, count: 3, minutes: 45, start: '09:00', end: '20:00', excludedDays: [] }
}

const days: Day[] = ['lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo']
const hour = /^([01]\d|2[0-3]):[0-5]\d$/

function checkDays(value: Day[]) {
  requireThat(Array.isArray(value) && value.length <= days.length)
  requireThat(new Set(value).size === value.length && value.every(day => days.includes(day)))
}

// Proyección explícita también al leer JSON persistido. No propagar metadatos de la fila.
export function checkedRules(rules: Rules): Rules {
  if (rules.scenario === 'academia') {
    const { scenario, day, capacity } = rules
    requireThat(day === 'jueves' || day === 'viernes')
    requireThat(capacity === 6 || capacity === 7)
    return { scenario, day, capacity }
  }
  const { scenario, count, minutes, start, end, excludedDays } = rules
  requireThat(scenario === 'agenda')
  requireThat(Number.isInteger(count) && count >= 1 && count <= 5)
  requireThat(Number.isInteger(minutes) && minutes >= 15 && minutes <= 120 && minutes % 15 === 0)
  requireThat(typeof start === 'string' && typeof end === 'string' && hour.test(start) && hour.test(end))
  requireThat(start < end)
  checkDays(excludedDays)
  return { scenario, count, minutes, start, end, excludedDays: days.filter(day => excludedDays.includes(day)) }
}

// Una corrección parcial conserva todas las demás restricciones del hilo.
export function correct(before: Rules, change: Change, policy: Policy): Rules {
  requireThat(change && change.scenario === before.scenario)
  if (before.scenario === 'academia' && change.scenario === 'academia') {
    fields(change, ['scenario'], ['day', 'capacity'])
    requireThat(change.day !== undefined || change.capacity !== undefined)
    const next = checkedRules({ ...before, ...change })
    requireThat(next.scenario === 'academia' && next.capacity <= policy.revision.maxCapacity)
    return next.day === before.day && next.capacity === before.capacity ? before : next
  }
  requireThat(before.scenario === 'agenda' && change.scenario === 'agenda')
  fields(change, ['scenario'], ['count', 'minutes', 'start', 'end', 'excludeDays', 'includeDays'])
  const { excludeDays = [], includeDays = [], ...patch } = change
  checkDays(excludeDays)
  checkDays(includeDays)
  requireThat(Object.keys(patch).length > 1 || excludeDays.length + includeDays.length > 0)
  requireThat(!includeDays.some(day => excludeDays.includes(day)))
  const excludedDays = days.filter(day =>
    (before.excludedDays.includes(day) || excludeDays.includes(day)) && !includeDays.includes(day))
  const next = checkedRules({ ...before, ...patch, excludedDays })
  requireThat(next.scenario === 'agenda' && next.count <= policy.planificacion.maxCount)
  const same = next.count === before.count && next.minutes === before.minutes
    && next.start === before.start && next.end === before.end
    && next.excludedDays.join() === before.excludedDays.join()
  return same ? before : next
}
