// Tiempo Unix en milisegundos. Todos los identificadores internos son opacos.
export type Scenario = 'academia' | 'agenda'
export type Day = 'lunes' | 'martes' | 'miércoles' | 'jueves' | 'viernes' | 'sábado' | 'domingo'
export type AcademyDay = 'jueves' | 'viernes'
export type Source = 'initial' | 'web' | 'ai' | 'mcp'

export type Rules =
  | { scenario: 'academia', day: AcademyDay, capacity: 6 | 7 }
  | { scenario: 'agenda', count: number, minutes: number, start: string, end: string, excludedDays: Day[] }

// Solo se envían las correcciones de este turno. La capacidad corresponde al jueves.
export type Change =
  | { scenario: 'academia', day?: AcademyDay, capacity?: 6 | 7 }
  | { scenario: 'agenda', count?: number, minutes?: number, start?: string, end?: string,
      excludeDays?: Day[], includeDays?: Day[] }

export interface Proposal { version: number, change: Change }
export interface Decision { version: number, optionId: string, action: 'confirm' | 'discard' }
export interface ChatInput { version: number, text: string, consent: true }
export interface Slot { day: Day, start: string, end: string }
export interface Option {
  id: string
  label: string
  slots: Slot[]
  capacity?: number
  occupied?: number
}
export interface Role {
  id: 'recepcion' | 'planificacion' | 'revision' | 'registro'
  label: string
  detail: string
}
export interface CaseState {
  version: number
  rules: Rules
  source: Source
  decision: Decision | null
}
export interface CaseView extends CaseState {
  scenario: Scenario
  options: Option[]
  roles: Role[]
}
export interface ChatMessage { role: 'user' | 'assistant', text: string }
export interface Thread { case: CaseView, messages: ChatMessage[] }

export interface Guest { id: string, expiresAt: number }
export type Scope = 'case:read' | 'case:propose'
export interface Grant {
  id: string
  guestId: string
  clientId: string
  scenario: Scenario
  scopes: Scope[]
  expiresAt: number
  revokedAt: number | null
}
export type GrantRequest = Pick<Grant, 'id' | 'clientId' | 'scenario' | 'scopes'>
export type GrantView = Omit<Grant, 'guestId'>
export interface Budget { global: number, perGuest: number }

export interface AiInput { text: string, case: CaseView }
export interface AiResult { change: Change | null, reply: string }
export interface Ai { interpret(input: AiInput): Promise<AiResult> }

export type CaseKey = { guestId: string, scenario: Scenario } | { grantId: string }
export interface Snapshot {
  now: number
  guest: Guest
  scenario: Scenario
  grant: Grant | null
  state: CaseState | null
  messages: ChatMessage[]
}
export interface Mutation<T> {
  result: T
  state?: CaseState
  append?: ChatMessage[]
}

// JSON efímero y opaco para el proveedor OAuth. take consume la fila atómicamente.
export interface OAuthStore {
  put(key: string, value: unknown, expiresAt: number): Promise<void>
  get(key: string): Promise<unknown | null>
  take(key: string): Promise<unknown | null>
  delete(key: string): Promise<void>
}

export interface Store {
  createGuest(guest: Guest): Promise<void>
  getGuest(id: string): Promise<Guest | null>
  withCase<T>(key: CaseKey, run: (snapshot: Snapshot) => Mutation<T>): Promise<T>
  reserveAi(guestId: string, budget: Budget): Promise<void>
  addGrant(grant: Grant): Promise<void>
  getGrant(id: string): Promise<Grant | null>
  listGrants(guestId: string): Promise<Grant[]>
  revokeGrant(guestId: string, grantId: string): Promise<void>
  oauth: OAuthStore
}

export interface Web {
  createGuest(guestId: string): Promise<Guest>
  getGuest(guestId: string): Promise<Guest>
  read(guestId: string, scenario: Scenario): Promise<Thread>
  propose(guestId: string, scenario: Scenario, proposal: Proposal): Promise<Thread>
  chat(guestId: string, scenario: Scenario, input: ChatInput): Promise<Thread>
  decide(guestId: string, scenario: Scenario, decision: Decision): Promise<Thread>
  listGrants(guestId: string): Promise<GrantView[]>
  revoke(guestId: string, grantId: string): Promise<void>
}
export interface Access {
  authorize(guestId: string, request: GrantRequest): Promise<Grant>
  resolve(grantId: string): Promise<Grant>
}
export interface Mcp {
  example(scenario: Scenario): CaseView
  read(grantId: string): Promise<CaseView>
  propose(grantId: string, proposal: Proposal): Promise<CaseView>
}
export interface Service { web: Web, access: Access, mcp: Mcp }

export const MAX_MESSAGES = 20
export const MAX_TEXT = 1000
export const GUEST_TTL_MS = 86_400_000
export const errorStatus = {
  INVALID_INPUT: 400, SESSION_EXPIRED: 401, FORBIDDEN: 403, NOT_FOUND: 404,
  VERSION_CONFLICT: 409, ALREADY_DECIDED: 409, OPTION_UNAVAILABLE: 409,
  AI_QUOTA: 429, AI_UNAVAILABLE: 503,
} as const
export type ErrorCode = keyof typeof errorStatus
export class DomainError extends Error {
  readonly code: ErrorCode
  readonly status: number
  constructor(code: ErrorCode) {
    super(code)
    this.name = 'DomainError'
    this.code = code
    this.status = errorStatus[code]
  }
}
