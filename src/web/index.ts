import type { Express } from 'express'
import type { OAuthStore, Service } from '../contracts/index.ts'
import { mountMcp, readMcpConfig } from '../mcp/index.ts'
import { createHttpApp } from './app.ts'

interface AppOptions {
  service: Service
  oauth: OAuthStore
  origin: string
  env?: NodeJS.ProcessEnv
  ready?: () => Promise<void>
  aiEnabled?: boolean
}

export function createApp({
  service, oauth, origin, env = process.env, ready, aiEnabled = false,
}: AppOptions): Express {
  const config = readMcpConfig(env)
  const { mcpExample, mcpLink } = config
  return createHttpApp({
    web: service.web, origin, ready, capabilities: { ai: aiEnabled, mcpExample, mcpLink },
    mount(app, browser) {
      if (mcpExample) mountMcp(app, {
        origin, mcp: service.mcp, access: service.access, oauth, ...browser,
      }, config)
    },
  })
}
