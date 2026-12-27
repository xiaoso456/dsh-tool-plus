/**
 * Several calls of one model step, in real shells: commands run side by side,
 * and whoever looks at files afterwards sees what the commands before it left.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { describe, expect, it } from 'vitest'
import { pluginHost } from '../support/plugin-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const CONFIG = { astGrepEnabled: true, autoBackgroundMs: 0 }

/** Ends well only while the command that leaves `theirs` runs too. */
const meet = (mine: string, theirs: string): string =>
  `touch ${mine}; for i in $(seq 100); do [ -e ${theirs} ] && echo met && exit 0; sleep 0.05; done; echo alone`

const conversationIn = async (files: Record<string, string> = {}, config: Record<string, unknown> = CONFIG) => {
  const dir = tempDir(files)
  return { dir, ...(await pluginHost(config)).conversation(dir) }
}

describe('calls of one step', () => {
  it('commands run side by side, also with a read between them', async () => {
    const { callTogether } = await conversationIn({ 'note.txt': 'a note\n' })
    const [first, read, second] = await callTogether(
      ['bash', { command: `(${meet('a', 'b')})` }],
      ['read', { path: 'note.txt' }],
      ['bash', { command: `(${meet('b', 'a')})` }],
    )
    expect(first!.text).toContain('met')
    expect(second!.text).toContain('met')
    expect(read!.text).toContain('a note')
  })

  it.each<[tool: string, args: Record<string, unknown>, found: string]>([
    ['read', { path: 'made.ts' }, 'needle(1)'],
    ['grep', { pattern: 'needle', path: '.' }, 'needle(1)'],
    ['glob', { path: '*.ts' }, 'made.ts'],
    ['ast_grep', { pat: 'needle($A)', path: '.' }, 'needle(1)'],
  ])('%s sees the file an earlier command makes', async (tool, args, found) => {
    const { callTogether } = await conversationIn()
    const [, result] = await callTogether(
      ['bash', { command: `sleep 1; echo 'needle(1)' > made.ts` }],
      [tool, args],
    )
    expect(result!.text).toContain(found)
  })

  it('so does a tool of the host that reads the file it is given', async () => {
    const { ctx } = await pluginHost(CONFIG)
    const { dir, callTogether } = await conversationIn()
    const dispose = ctx.tools.register(defineTool({
      name: 'document_render',
      description: 'stand-in',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      isConcurrencySafe: () => true,
      execute: async () => fs.existsSync(path.join(dir, 'report.docx')) ? 'rendered' : 'no such file',
    }))
    try {
      const [, rendered] = await callTogether(['bash', { command: 'sleep 1; touch report.docx' }], ['document_render', {}])
      expect(rendered!.text).toBe('rendered')
    } finally {
      dispose()
    }
  })

  it('a write comes after the commands before it and before the ones after it', async () => {
    const { callTogether } = await conversationIn({ 'log.txt': 'old\n' })
    const [before, , after] = await callTogether(
      ['bash', { command: 'sleep 1; cat log.txt' }],
      ['write', { path: 'log.txt', content: 'new\n' }],
      ['bash', { command: 'cat log.txt' }],
    )
    expect(before!.text).toContain('old')
    expect(after!.text).toContain('new')
  })

  it('a command that is left to the background is not waited for any longer', async () => {
    const { callTogether } = await conversationIn({ 'note.txt': 'a note\n' }, { ...CONFIG, autoBackgroundMs: 1_000 })
    const startedAt = performance.now()
    const [command, read] = await callTogether(['bash', { command: 'sleep 8' }], ['read', { path: 'note.txt' }])
    expect(command!.text).toContain('backgrounded as job')
    expect(read!.text).toContain('a note')
    expect(performance.now() - startedAt).toBeLessThan(6_000)
  })

  it('an alias set beside another command works in the next step', async () => {
    const { callTogether, bash } = await conversationIn()
    await callTogether(['bash', { command: 'sleep 0.5' }], ['bash', { command: `alias later='echo set beside'` }])
    expect((await bash('later')).text).toContain('set beside')
  })

  it('a stopped turn does not leave a read waiting', async () => {
    const { ctx } = await pluginHost(CONFIG)
    const { agent } = await conversationIn({ 'note.txt': 'a note\n' })
    const turn = new AbortController()
    const calls = [['bash', { command: 'sleep 30' }], ['read', { path: 'note.txt' }]] as const
    const batch = ctx.tools.execute({
      agent, signal: turn.signal,
      calls: calls.map(([name, args], index) => ({ type: 'tool-call' as const, id: `stopped-${index}` as never, name, arguments: JSON.stringify(args) })),
    })
    setTimeout(() => { turn.abort() }, 500)
    const { results } = await batch
    expect(results.map(({ result }) => result.isError)).toEqual([true, true])
  }, 15_000)
})

describe('the session directory after commands that overlapped', () => {
  it.each<[label: string, commands: string[], expected: string]>([
    ['one moved, the other ended last where it began', ['cd one', 'sleep 1'], 'one'],
    ['one moved inside its command, the other ended last', [':; cd one', 'sleep 1'], 'one'],
    ['both moved: the later call, though it ended first', ['sleep 1; cd one', 'cd two'], 'two'],
    ['one moved, the later one named where both began', ['cd one', 'cd . && sleep 1'], ''],
    ['none moved', ['sleep 1', 'true'], ''],
  ])('%s', async (_label, commands, expected) => {
    const { dir, callTogether, bash } = await conversationIn({ 'one/x': '', 'two/x': '' })
    await callTogether(...commands.map(command => ['bash', { command }] as [string, Record<string, unknown>]))
    fs.writeFileSync(path.join(dir, expected, 'here'), '')
    expect((await bash('[ -e here ] && echo stayed || pwd')).text).toContain('stayed')
  })
})
