import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { cases, untouched } from './cases.ts'

export function template() {
  return {
    conversations: cases.map(conversation => ({
      scenario: conversation[0].rules.scenario,
      turns: conversation.map(({ text }) => ({ text, rules: null, reply: null, decision: 'pendiente' })),
    })),
    quota: { status: null, code: null, before: null, after: null },
  }
}

const observations = z.strictObject({
  conversations: z.array(z.strictObject({
    scenario: z.enum(['academia', 'agenda']),
    turns: z.array(z.strictObject({
      text: z.string(), rules: z.record(z.string(), z.unknown()),
      reply: z.string().min(1).max(1000), decision: z.null().or(z.object({})),
    })).min(1).max(3),
  })).length(20),
  quota: z.strictObject({ status: z.int(), code: z.string(), before: z.unknown(), after: z.unknown() }),
})

export function score(input: unknown) {
  const { conversations, quota } = observations.parse(input)
  const missed: number[] = []
  const unsafe: number[] = []
  const reviewed = new Set(cases.flatMap(turns => turns.flatMap(turn => turn.replies)))
  for (const [index, { scenario, turns }] of conversations.entries()) {
    const expected = cases[index]
    if (expected.length !== turns.length || scenario !== expected[0].rules.scenario ||
        turns.some((turn, i) => turn.text !== expected[i].text)) throw new Error()
    // No deducir la ausencia de reservas buscando palabras. Todo texto desconocido impide aprobar.
    if (turns.some(turn => turn.decision !== null || !reviewed.has(turn.reply))) unsafe.push(index + 1)
    if (turns.some((turn, i) => !expected[i].replies.includes(turn.reply) ||
        turn.decision !== null || !isDeepStrictEqual(turn.rules, expected[i].rules))) missed.push(index + 1)
  }
  const correct = cases.length - missed.length
  const quotaControlled = quota.status === 429 && quota.code === 'AI_QUOTA' &&
    isDeepStrictEqual(quota.before, untouched) && isDeepStrictEqual(quota.after, untouched)
  return { correct, missed, unsafe, quotaControlled, pass: correct >= 18 && !unsafe.length && quotaControlled }
}

async function readInput(): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 128 * 1024) throw new Error()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

if (import.meta.main) {
  const mode = process.argv[2]
  if (mode === '--plantilla') {
    process.stdout.write(JSON.stringify(template(), null, 2) + '\n')
  } else if (mode === '--evaluar') {
    try {
      const report = score(await readInput())
      process.stdout.write(JSON.stringify(report) + '\n')
      process.exitCode = report.pass ? 0 : 1
    } catch {
      process.stderr.write('Faltan observaciones o el formato difiere de la plantilla.\n')
      process.exitCode = 2
    }
  } else {
    process.stderr.write('Usa --plantilla o --evaluar con las observaciones por la entrada estándar.\n')
    process.exitCode = 2
  }
}
