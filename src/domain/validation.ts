import { DomainError, MAX_TEXT } from '../contracts/index.ts'
import type { ErrorCode, Scenario } from '../contracts/index.ts'

export function requireThat(condition: unknown, code: ErrorCode = 'INVALID_INPUT'): asserts condition {
  if (!condition) throw new DomainError(code)
}

// Los tipos no validan JSON de un navegador, de una herramienta ni de un modelo.
export function fields(value: unknown, required: string[], optional: string[] = []) {
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value))
  const proto = Object.getPrototypeOf(value)
  requireThat(proto === Object.prototype || proto === null)
  requireThat(required.every(key => Object.hasOwn(value, key)))
  for (const [key, item] of Object.entries(value)) {
    requireThat((required.includes(key) || optional.includes(key)) && item !== undefined)
  }
}

export function isScenario(value: unknown): value is Scenario {
  return value === 'academia' || value === 'agenda'
}

export function isText(value: unknown, limit = MAX_TEXT): value is string {
  return typeof value === 'string' && value.length <= limit && !!value.trim() && !value.includes('\0')
}

export function isVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

export function isActive(expiry: number, now: number): boolean {
  return Number.isSafeInteger(expiry) && Number.isSafeInteger(now) && now >= 0 && now < expiry
}
