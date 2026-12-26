/**
 * Self-check of the fake model server. Its mistakes are silent in the end-to-end runs: a missing
 * `reasoning_content` only means no thinking block ever shows, a wrong bucket shifts the whole script.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { loadScenarioFile, normalizeScenario } from './scenario.ts'
import { startMockOpenAI, type MockOpenAIServer } from './server.ts'

const servers: MockOpenAIServer[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
})

const SCRIPT = {
  name: 'self-check',
  defaults: { chunkSize: 4 },
  turns: [
    { name: 'title', match: { firstUserMessageContains: 'title please' }, text: 'A title' },
    { name: 'call', match: { requestIndex: 0 }, reasoning: 'look first', toolCalls: [{ id: 'c1', name: 'bash', arguments: '{"command":"echo hi"}', argumentChunks: 3 }] },
    { name: 'done', match: { toolResultContains: 'hi' }, text: 'finished' },
  ],
}

async function start(script: unknown = SCRIPT) {
  const server = await startMockOpenAI({ scenario: normalizeScenario(script) })
  servers.push(server)
  const chat = (first: string, extra: Record<string, unknown> = {}, ...more: unknown[]) => fetch(`${server.url}/chat/completions`, {
    method: 'POST',
    body: JSON.stringify({ model: 'mock-model', messages: [{ role: 'user', content: first }, ...more], ...extra }),
  })
  return { server, chat }
}

describe('mock model server', () => {
  it('streams reasoning, text and tool calls the way the client reassembles them', async () => {
    const { chat } = await start()
    const body = await (await chat('run', { stream: true })).text()
    const frames = body.trimEnd().split('\n\n').map(frame => frame.replace(/^data: /, ''))
    expect(frames.pop()).toBe('[DONE]')

    const choices = frames.flatMap(frame => (JSON.parse(frame) as { choices: { delta: Record<string, any>; finish_reason: string | null }[] }).choices)
    const calls = choices.flatMap(choice => choice.delta.tool_calls ?? [])
    expect(choices.map(choice => choice.delta.reasoning_content ?? '').join('')).toBe('look first')
    expect(calls[0]).toMatchObject({ index: 0, id: 'c1', function: { name: 'bash' } })
    expect(calls.map(call => call.function.arguments).join('')).toBe('{"command":"echo hi"}')
    expect(choices.at(-1)?.finish_reason).toBe('tool_calls')
  })

  it('advances each conversation on its own, whatever else is asked in between', async () => {
    const { server, chat } = await start()
    await chat('run')
    await chat('title please')
    await chat('run', {}, { role: 'tool', content: 'hi' })
    expect(server.requests.map(request => request.turn)).toEqual(['call', 'title', 'done'])

    const seen = await (await fetch(new URL('/__mock/requests', server.url))).json() as { requests: unknown[] }
    expect(seen.requests).toEqual(server.requests)
  })

  it('fails loudly when the script does not fit, and only counts real requests', async () => {
    const { server, chat } = await start()
    expect((await fetch(`${server.url}/nope`, { method: 'POST' })).status).toBe(404)
    await chat('run')
    const second = await chat('run')
    expect(second.status).toBe(500)
    expect(await second.json()).toMatchObject({ error: { code: 'script_exhausted' } })
    expect(server.requests.map(request => request.turn)).toEqual(['call', 'script_exhausted'])
  })

  it('loads the shipped scenario with its placeholders filled in', () => {
    const file = fileURLToPath(new URL('./scenarios/tool-plus-all-tools.json', import.meta.url))
    const scenario = loadScenarioFile(file, { tokens: { '<scratch>': 'C:/scratch', '<fixtures>': 'C:/fixtures', '<assets>': 'C:/assets', '<bashRepo>': '/c/repo', '<BASHRepo>': '/C/repo', '<bashScratch>': '/c/scratch' } })
    const calls = scenario.turns.flatMap(turn => turn.toolCalls ?? []).map(call => JSON.stringify(JSON.parse(call.arguments)))
    expect(calls.join('\n')).toContain('C:/scratch/fixture.ts')
    expect(calls.join('\n')).not.toMatch(/<\w+>/)
  })
})
