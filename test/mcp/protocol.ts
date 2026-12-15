import express from 'express'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Scenario } from '../../src/contracts/index.ts'
import { mountMcp } from '../../src/mcp/index.ts'
import { config, fixture, inProcess, origin } from './fixtures.ts'

export function protocol() {
  const flow = fixture()
  const app = express()
  mountMcp(app, flow.deps, config)
  const send = inProcess(app)
  async function connect(token?: string) {
    const url = new URL(token ? '/mcp' : '/mcp/example', origin)
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: send,
      requestInit: token ? { headers: { authorization: 'Bearer ' + token } } : {},
    })
    const client = new Client({ name: 'prueba', version: '1' })
    await client.connect(transport)
    return { client, transport }
  }
  async function authorize(propose: boolean, scenario: Scenario = 'academia') {
    const { allow } = await flow.start()
    const { exchange } = await allow(propose, scenario)
    return (await exchange()).access_token
  }
  return { ...flow, app, send, connect, authorize }
}
