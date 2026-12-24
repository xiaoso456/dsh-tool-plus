/**
 * What happens between an `ast_edit` preview and applying or discarding it: the
 * model is reminded once, other calls wait, and a preview it keeps ignoring is
 * dropped. The steps are fired the way the host's agent loop does.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { describe, expect, it } from 'vitest'
import { pluginHost } from '../support/plugin-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const textOf = (messages: readonly UserMessage[]) => messages.map(message => message.content.map(block => block.type === 'text' ? block.text : '').join('')).join('\n')

/** A conversation whose steps and turn ends the test plays itself. */
async function model(files: Record<string, string> = { 'a.ts': 'foo(1);\n' }) {
  const host = await pluginHost({ astEditEnabled: true })
  const dir = tempDir(files)
  const { agent, call } = host.conversation(dir)
  const steered: UserMessage[] = []
  Object.assign(agent, { steer: (message: UserMessage) => { steered.push(message) } })
  const events = agentEvents(host.ctx, agent)
  const { signal } = new AbortController()
  return {
    call,
    source: (name = 'a.ts') => fs.readFileSync(path.join(dir, name), 'utf8'),
    preview: (name = 'a.ts') => call('ast_edit', { ops: [{ pat: 'foo($A)', out: 'bar($A)' }], paths: [name] }),
    /** Start the next step; returns what the model is told with it. */
    step: async () => {
      const decision = await events.waterfall('agent/pre-step', { messages: [], turn: 1, step: 2, signal, modelSelection: {} as never }, async () => ({ kind: 'enter' as const, messages: [] }))
      return decision.kind === 'enter' ? textOf(decision.messages) : ''
    },
    /** The model answers without a call; returns what keeps the turn going. */
    stop: async () => {
      await events.serial('agent/turn-stopping', { turn: 1, signal })
      return textOf(steered.splice(0))
    },
  }
}

describe('a pending preview', () => {
  it('is mentioned once, holds back every other call, and lets go once applied', async () => {
    const { call, preview, source, step, stop } = await model()
    expect(await step()).toBe('')
    expect((await preview()).isError).toBe(false)
    expect((await call('read', { path: 'a.ts' })).isError).toBe(false) // same message as the preview: not told yet

    expect(await step()).toMatch(/`ast_edit` result above: PREVIEW[^]*call `ast_edit_apply`[^]*or `ast_edit_discard`/)
    const early = await call('write', { path: 'a.ts', content: 'overwritten' })
    expect([early.isError, early.text]).toEqual([true, expect.stringContaining('Not executed: call the `ast_edit_apply` or `ast_edit_discard` tool')])
    expect(await step()).toBe('')

    expect((await call('ast_edit_apply', { reason: 'as intended' })).text).toContain('Applied 1 replacement')
    expect(source()).toBe('bar(1);\n')
    expect((await call('read', { path: 'a.ts' })).isError).toBe(false)
    expect([await step(), await stop()]).toEqual(['', ''])
  })

  it('keeps the turn open when the model stops without settling it', async () => {
    const { call, preview, step, stop } = await model()
    await preview()
    await step()
    expect(await stop()).toContain('Finalize now')
    await step()
    await call('ast_edit_discard', { reason: 'not needed' })
    expect(await stop()).toBe('')
  })

  it('is dropped after three steps of ignoring it, with the files untouched', async () => {
    const { call, preview, source, step, stop } = await model()
    await preview()
    await step()
    const ignoring = [() => call('glob', { path: '*' }), stop, () => call('glob', { path: '*' })]
    const told: string[] = []
    for (const ignore of ignoring) {
      await ignore()
      told.push(await step())
    }
    expect(told).toEqual(['', '', expect.stringContaining('Discarded: AST Edit: 1 replacement in 1 file.')])
    expect(source()).toBe('foo(1);\n')
    expect((await call('glob', { path: '*' })).isError).toBe(false)
    expect(await stop()).toBe('')
    expect((await call('ast_edit_apply', { reason: 'too late' })).text).toContain('No pending action')
  })

  it('stacked previews are asked about one after the other, and other conversations are not held up', async () => {
    const files = { 'a.ts': 'foo(1);\n', 'b.ts': 'foo(2);\n' }
    const [busy, other] = [await model(files), await model(files)]
    await busy.preview('a.ts')
    await busy.preview('b.ts')
    expect(await busy.step()).toContain('Finalize now')
    await busy.call('ast_edit_apply', { reason: 'b first' })
    expect([busy.source('a.ts'), busy.source('b.ts')]).toEqual(['foo(1);\n', 'bar(2);\n'])
    expect(await busy.step()).toContain('Finalize now')

    expect(await other.step()).toBe('')
    expect((await other.call('read', { path: 'a.ts' })).isError).toBe(false)
  })

  it('comes with its two tools, which exist only while ast_edit is on', async () => {
    const names = async (astEditEnabled: boolean) => (await pluginHost({ astEditEnabled })).ctx.tools.getAll().map(tool => tool.name).filter(name => name.startsWith('ast_edit'))
    expect(await names(true)).toEqual(['ast_edit', 'ast_edit_apply', 'ast_edit_discard'])
    expect(await names(false)).toEqual([])
  })
})
