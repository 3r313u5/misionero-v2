import type { Request } from 'express'
import type { Access, Mcp, OAuthStore } from '../contracts/index.ts'

export interface McpDeps {
  origin: string
  mcp: Mcp
  access: Access
  oauth: OAuthStore
  guestId(req: Request): Promise<string>
  checkCsrf(req: Request): void
}
