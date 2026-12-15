import { Buffer } from 'node:buffer'
import { z } from 'zod'
import { DomainError } from '../contracts/index.ts'
import type { Ai } from '../contracts/index.ts'
import { interpretAnswer, prepare } from './conversation.ts'

const MAX_REQUEST = 8 * 1024
const MAX_RESPONSE = 16 * 1024
const TIMEOUT_MS = 12_000
const MODEL = '@cf/openai/gpt-oss-20b'

function positive(limit: string | undefined) {
  return !!limit && /^[1-9]\d*$/.test(limit) && Number.isSafeInteger(Number(limit))
}

async function readJson(response: Response): Promise<unknown> {
  if (response.status !== 200 || response.redirected || !response.body ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
      Number(response.headers.get('content-length')) > MAX_RESPONSE) {
    throw new Error()
  }
  // El tamaño anunciado no basta para una respuesta comprimida o por fragmentos.
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let json = ''
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > MAX_RESPONSE) throw new Error()
    json += decoder.decode(chunk, { stream: true })
  }
  return JSON.parse(json + decoder.decode())
}

// Solo se proyecta una respuesta final completa. Se ignoran metadatos y razonamiento.
const result = z.object({
  error: z.null().optional(),
  choices: z.tuple([z.object({
    index: z.literal(0),
    finish_reason: z.literal('stop'),
    message: z.object({
      role: z.literal('assistant'), content: z.string().min(1).max(2048),
      tool_calls: z.array(z.never()).nullish(), function_call: z.null().optional(), refusal: z.null().optional(),
    }),
  })]),
})

export function createAi(env: NodeJS.ProcessEnv, request: typeof fetch = globalThis.fetch): Ai | undefined {
  const account = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_API_TOKEN
  if (env.AI_WORKERS_FREE !== 'true' || !positive(env.AI_GLOBAL_LIMIT) || !positive(env.AI_PER_GUEST_LIMIT) ||
      !account || !/^[a-f0-9]{32}$/i.test(account) || !token || !/^[A-Za-z0-9._~+/-]{1,512}={0,2}$/.test(token)) {
    return undefined
  }

  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1/chat/completions`
  return {
    async interpret(input) {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS)
      try {
        const { messages, view } = prepare(input)
        const body = JSON.stringify({
          model: MODEL, messages, max_tokens: 512, response_format: { type: 'json_object' }, stream: false,
        })
        if (Buffer.byteLength(body) > MAX_REQUEST) throw new Error()
        const response = await request(url, {
          method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body, signal: controller.signal,
        })
        if (response.status === 429) throw new DomainError('AI_QUOTA')
        const [choice] = result.parse(await readJson(response)).choices
        controller.signal.throwIfAborted()
        return interpretAnswer(JSON.parse(choice.message.content), view)
      } catch (error) {
        if (error instanceof DomainError && error.code === 'AI_QUOTA') throw new DomainError('AI_QUOTA')
        throw new DomainError('AI_UNAVAILABLE')
      } finally {
        clearTimeout(timeout)
        controller.abort()
      }
    },
  }
}
