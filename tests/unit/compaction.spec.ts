/** Our compaction rows on the real agent loop, against the official ones. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolPlusSettings } from '../../src/config/fields.ts'
import { countText } from '../../src/compaction/core/tokens.ts'
import * as shell from '../../src/tools/bash/dsh-cmds-install.ts'
import { mountCompaction, type CompactionHostOptions } from '../support/compaction-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

/** Different lines for every path, about 1000 tokens. */
const files = (path: string): string => Array.from({ length: 85 }, (_, line) => `${path} line ${line} and what else stands here`).join('\n')
const huge = (path: string): string => Array.from({ length: 12 }, (_, part) => files(`${path} part ${part}`)).join('\n')
const paths = (count: number, prefix = 'f'): string[] => Array.from({ length: count }, (_, index) => `${prefix}${index}.txt`)
const FILE_TOKENS = countText(files('f0.txt'))

/** The window leaves 16 000 tokens before the official threshold. */
const WINDOW = 20_000
const THRESHOLD = 16_000
const ON: Partial<ToolPlusSettings> = { compactionEnabled: true, compactionTrigger: 'preset', compactionKeepTokens: 4_000, compactionWriteAhead: false }

const hosts: Awaited<ReturnType<typeof mountCompaction>>[] = []
async function mount(settings: Partial<ToolPlusSettings> = ON, options: Omit<CompactionHostOptions, 'settings'> = {}) {
  const host = await mountCompaction({ settings, files, window: WINDOW, ...options })
  hosts.push(host)
  return { ...host, chat: await host.conversation() }
}
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

const checkpoints = (visible: string[]): string[] => visible.filter(message => message.includes('<compacted-summary>'))
/** How many requests of the kinds that write a checkpoint stand in the list. */
const writes = (kinds: string[]): string[] => kinds.filter(kind => kind !== 'step')

describe('switched off', () => {
  it('sends the model exactly what the official compaction sends', async () => {
    // Long outputs too: the official pruner cuts those before a summary.
    const long = (path: string): string => path.startsWith('long') ? files(path).repeat(4) : files(path)
    const run = async (official: boolean) => {
      const { requests, chat } = await mount({}, { official, files: long })
      await chat.say('go', [...paths(8), 'long.txt', ...paths(24, 'g')])
      const result = await chat.compact()
      await chat.say('and finish', paths(2, 'h'))
      return { result: result.kind, requests: requests.map(({ kind, model, text }) => ({ kind, model, text })) }
    }
    const official = await run(true)
    expect(official.requests.filter(({ kind }) => kind === 'official').length).toBeGreaterThan(1)
    expect(await run(false)).toEqual(official)
  })
})

describe('switched on', () => {
  it('continues the live conversation for a handoff and keeps the recent part', async () => {
    const { requests, chat } = await mount()
    await chat.say('go', paths(20))
    const at = requests.findIndex(({ kind }) => kind === 'handoff')
    const [before, handoff, after] = requests.slice(at - 1, at + 2)
    // The provider has cached the last request; the handoff must begin with all of it.
    expect(handoff!.text.startsWith(before!.text)).toBe(true)
    expect(handoff!.options.tools).toEqual(before!.options.tools)

    // The successor has to know who wrote it; the file list belongs to the document.
    expect(after!.text).toMatch(/<handoff>\n## Goal\nhandoff summary 1[^]*f0\.txt \(Read\)[^]*<\/handoff>/)
    expect(after!.text).toContain(files(`f${at - 1}.txt`))
    expect(after!.text).not.toContain(files('f0.txt'))
  })

  it.each([
    ['as much as it can', 0, 50_000],
    ['no more than the user allows', 20_000, 20_000],
  ])('lets the model write %s, for a handoff and for /compact', async (_case, compactionSummaryMaxTokens, expected) => {
    const { requests, chat } = await mount({ ...ON, compactionTrigger: 'tokens', compactionTriggerTokens: THRESHOLD, compactionSummaryMaxTokens }, { window: 200_000, maxOutput: 50_000 })
    await chat.say('go', paths(20))
    await chat.compact()
    const written = requests.filter(({ kind }) => kind !== 'step')
    expect(new Set(written.map(({ kind }) => kind))).toEqual(new Set(['handoff', 'soft']))
    for (const { options } of written) expect(options.maxTokens).toBe(expected)
  })

  it('updates a handoff document as it was written, without its introduction', async () => {
    const { requests, chat } = await mount()
    await chat.say('go', paths(20))
    await chat.compact()
    const update = requests.find(({ kind, text }) => kind === 'soft' && text.includes('handoff summary'))
    expect(update!.text).toMatch(/<previous-summary>\n## Goal\nhandoff summary/)
    expect(update!.text).not.toContain('</handoff>')
  })

  it('uses a separate summary for /compact whatever the order says, and updates it the second time', async () => {
    const { chat, requests, kinds } = await mount({ ...ON, compactionMethods: ['handoff', 'shake'] })
    await chat.say('go', paths(4))
    await chat.say('a second turn', paths(1, 'e'))
    expect(await chat.compact()).toMatchObject({ kind: 'success' })
    expect(checkpoints(chat.visible())).toHaveLength(1)
    expect(checkpoints(chat.visible())[0]).toContain('soft summary 1')
    await chat.say('more', paths(4, 'g'))
    expect(await chat.compact()).toMatchObject({ kind: 'success' })
    expect(checkpoints(chat.visible())).toHaveLength(1)
    const updated = requests.filter(({ kind }) => kind === 'soft').at(-1)!
    expect(updated.text).toMatch(/<previous-summary>[\s\S]*soft summary 1[\s\S]*<\/previous-summary>/)
    expect(kinds()).not.toContain('handoff')
  })

  it.each([
    ['stays word for word', ON, /^tool: f9\.txt/m, /<recent-messages>/],
    ['is quoted by the official engine when switched off', { ...ON, compactionEnabled: false }, /<recent-messages>/, /^tool: f/m],
  ])('before a switch to a smaller model the recent part %s', async (_case, settings, kept, gone) => {
    const { chat } = await mount(settings)
    await chat.say('go', paths(10))
    expect(checkpoints(chat.visible())).toHaveLength(0)
    chat.switchTo('small')
    await chat.say('go on')
    const text = chat.visible().join('\n')
    expect(checkpoints(chat.visible())).toHaveLength(1)
    expect(text).toMatch(kept)
    expect(text).not.toMatch(gone)
  })

  it('follows a changed setting in an open conversation', async () => {
    const { chat, set, kinds } = await mount({ ...ON, compactionEnabled: false })
    const compactedBy = async (change: Partial<ToolPlusSettings>): Promise<string> => {
      set(change)
      const before = kinds().length
      await chat.say('go', paths(16))
      return writes(kinds().slice(before))[0]!
    }
    expect(await compactedBy({ compactionEnabled: true })).toBe('handoff')
    expect(await compactedBy({ compactionMethods: ['soft'] })).toMatch(/^soft/)
    expect(await compactedBy({ compactionMethods: [] })).toBe('official')
    expect(await compactedBy({ compactionMethods: ['handoff'], compactionEnabled: false })).toBe('official')
  })

  it('writes the separate summary with the chosen model, and falls back to the session\'s own', async () => {
    const { chat, requests, script } = await mount({ ...ON, compactionMethods: ['soft'], compactionSoftModel: 'scripted/writer' })
    await chat.say('go', paths(4))
    script.refuse.push({ kind: 'soft', how: 'error' })
    await chat.compact()
    const models = requests.filter(({ kind }) => kind !== 'step').map(({ model }) => model)
    expect(models[0]).toBe('writer')
    expect(models.at(-1)).toBe('main')
    await chat.say('more', paths(4, 'g'))
    await chat.compact()
    expect(requests.at(-1)!.model).toBe('writer')
  })

  it.each([
    ['20% of the window', { compactionTrigger: 'percent', compactionTriggerPercent: 20 }, 4_000],
    ['a fixed size', { compactionTrigger: 'tokens', compactionTriggerTokens: 7_000 }, 7_000],
    ['the preset\'s share', {}, THRESHOLD],
    ['the preset\'s share when the number is 0', { compactionTrigger: 'tokens', compactionTriggerTokens: 0 }, THRESHOLD],
    ['99% of the window', { compactionTrigger: 'percent', compactionTriggerPercent: 99 }, 0.99 * WINDOW],
  ])('starts at %s', async (_case, change, threshold) => {
    const { chat, requests, kinds } = await mount({ ...ON, compactionKeepTokens: 1_000, ...change })
    await chat.say('go', paths(24))
    const last = requests[kinds().findIndex(kind => kind !== 'step') - 1]!
    // One more step crossed the line.
    const size = countText(last.text)
    expect(size).toBeGreaterThan(threshold - 2.5 * FILE_TOKENS)
    expect(size).toBeLessThan(threshold + FILE_TOKENS)
  })
})

describe('where the full history is', () => {
  /** A host that keeps its sessions at `location`, and a shell that has the bundled commands or has none. */
  async function mountWithLog(settings: Partial<ToolPlusSettings>, stat: () => Promise<unknown>, bundled = true) {
    vi.spyOn(shell, 'shellFinds').mockResolvedValue(bundled)
    const host = await mount(settings)
    host.ctx.provide('sessionPersistence' as never, { stat } as never)
    return host
  }
  const at = (path: string, kind = 'jsonl') => async () => ({ location: { kind, path } })
  const packed = at('C:\\logs\\s.jsonl.zstd')
  afterEach(() => { vi.restoreAllMocks() })

  it.each(['handoff', 'soft'] as const)('is said once by a %s, however often it compacts', async (method) => {
    const { chat, kinds } = await mountWithLog({ ...ON, compactionMethods: [method] }, packed)
    await chat.say('go', paths(40))
    expect(writes(kinds()).length).toBeGreaterThan(1)
    const [summary] = checkpoints(chat.visible())
    expect(summary!.split('zstdcat < "C:/logs/s.jsonl.zstd"')).toHaveLength(2)
  })

  it('is said by /compact', async () => {
    const { chat } = await mountWithLog(ON, packed)
    await chat.say('go', paths(4))
    await chat.compact()
    expect(checkpoints(chat.visible())[0]).toContain('C:/logs/s.jsonl.zstd')
  })

  it('is searched without unpacking when the host does not compress', async () => {
    const { chat } = await mountWithLog(ON, at('/logs/s.jsonl'), false)
    await chat.say('go', paths(16))
    expect(checkpoints(chat.visible())[0]).toMatch(/^grep .* "\/logs\/s\.jsonl"$/m)
  })

  it.each([
    ['is switched off', { ...ON, compactionHistoryPath: false }, packed, true],
    ['has no file', ON, async () => undefined, true],
    ['is in a database', ON, at('/logs/sessions.db', 'sqlite'), true],
    ['cannot be asked for', ON, async () => { throw new Error('no access') }, true],
    ['cannot be unpacked', ON, packed, false],
  ] as const)('is left out when it %s', async (_case, settings, stat, bundled) => {
    const { chat } = await mountWithLog(settings, stat, bundled)
    await chat.say('go', paths(16))
    const [summary] = checkpoints(chat.visible())
    expect(summary).toContain('summary 1')
    expect(summary).not.toMatch(/earlier-conversation|\/logs/)
  })
})

describe('when a method fails', () => {
  it.each([
    ['fails', (script: Awaited<ReturnType<typeof mount>>['script']) => { script.refuse.push({ kind: 'handoff', how: 'error' }) }],
    ['writes no handoff document', (script: Awaited<ReturnType<typeof mount>>['script']) => { script.answer = kind => kind === 'handoff' ? 'I will just go on.' : `${kind} summary` }],
    ['writes more than it replaces', (script: Awaited<ReturnType<typeof mount>>['script']) => { script.answer = kind => kind === 'handoff' ? `## Goal\n${huge('x')}${huge('y')}` : `${kind} summary` }],
  ])('takes the next one when the first %s', async (_case, arrange) => {
    const { chat, script, kinds } = await mount()
    arrange(script)
    await chat.say('go', paths(16))
    expect(writes(kinds()).slice(0, 2)).toEqual(['handoff', 'soft-prefix'])
    expect(checkpoints(chat.visible())[0]).toContain('soft-prefix summary')
  })

  it.each([
    ['sends a dropped request again', { compactionRetryCount: 1 }, ['handoff', 'handoff'], 'handoff summary 2'],
    ['takes the next one at once when retry is off', { compactionRetryCount: 0 }, ['handoff', 'soft-prefix'], 'soft-prefix summary'],
  ])('%s', async (_case, change, expected, summary) => {
    const { chat, script, kinds } = await mount({ ...ON, ...change })
    script.refuse.push({ kind: 'handoff', how: 'dropped' })
    await chat.say('go', paths(16))
    expect(writes(kinds()).slice(0, 2)).toEqual(expected)
    const [checkpoint] = checkpoints(chat.visible())
    expect(checkpoint).toContain(summary)
    expect(checkpoint).not.toContain('only the start of')
  })

  it('needs no model for the last one, and keeps the full outputs readable', async () => {
    const { chat, kinds } = await mount({ ...ON, compactionMethods: ['shake'] }, { window: 60_000 })
    await chat.say('go', paths(60))
    expect(new Set(kinds())).toEqual(new Set(['step']))
    const text = chat.visible().join('\n')
    expect(text).not.toContain(files('f0.txt'))
    expect(text).toContain(files('f59.txt'))
    const kept = fs.readFileSync(/recover: (.+?\.txt) \(region 1\)/.exec(text)![1]!, 'utf8')
    expect(kept).toContain(files('f0.txt'))
    // The log still has every output as it was.
    expect(JSON.stringify(chat.log())).toContain('f0.txt line 84')
  })

  it('leaves the conversation alone when nothing works', async () => {
    const { chat, script } = await mount({ ...ON, compactionMethods: ['handoff', 'soft'] })
    await chat.say('go', paths(4))
    const before = chat.visible()
    script.refuse.push({ kind: 'soft', how: 'error' }, { kind: 'soft-prefix', how: 'error' })
    expect(await chat.compact()).toMatchObject({ kind: 'error' })
    expect(chat.visible()).toEqual(before)
    await chat.say('go on', paths(1, 'g'))
    expect(chat.visible().at(-1)).toBe('assistant: done')
  })

  it('shortens the results of one huge step when there is nothing else to replace', async () => {
    const { chat, kinds } = await mount({ ...ON, compactionMethods: ['soft'] }, { files: huge })
    await chat.say('go', ['one.txt', 'two.txt'])
    expect(kinds().at(-1)).toBe('step')
    expect(chat.visible().at(-1)).toBe('assistant: done')
    expect(chat.visible().join('\n')).toMatch(/\[shaken ~\d+ tokens — recover: /)
  })

  it('recovers when the provider refuses a step for its length', async () => {
    const { chat, script, kinds } = await mount()
    await chat.say('go', paths(6))
    script.refuse.push({ kind: 'step', how: 'too-long' })
    await chat.say('more', paths(1, 'g'))
    // Never with a handoff: it would send what was just refused.
    expect(writes(kinds()).length).toBeGreaterThan(0)
    expect(kinds()).not.toContain('handoff')
    expect(chat.visible().at(-1)).toBe('assistant: done')
  })
})

describe('writing ahead', () => {
  const AHEAD: Partial<ToolPlusSettings> = { ...ON, compactionWriteAhead: true, compactionWriteAheadTokens: 4_000 }
  /** A turn that ends while a compaction request is still open, and the steps the model took meanwhile. */
  async function heldRun(method: 'handoff' | 'soft', reads = 13, change: Partial<ToolPlusSettings> = {}) {
    const host = await mount({ ...AHEAD, compactionMethods: [method], ...change })
    const { chat, script, kinds } = host
    const held = Promise.withResolvers<void>()
    script.hold = held.promise
    await chat.say('go', paths(reads))
    const written = kinds().findIndex(kind => kind !== 'step')
    expect(written).toBeGreaterThan(0)
    const release = (): void => { held.resolve(); script.hold = undefined }
    return { ...host, release, steps: kinds().slice(written).filter(kind => kind === 'step').length }
  }

  it.each(['handoff', 'soft'] as const)('%s runs beside the conversation and is put in when it is due', async (method) => {
    const { chat, kinds, steps, release } = await heldRun(method)
    expect(steps).toBeGreaterThan(0)
    expect(checkpoints(chat.visible())).toEqual([])
    const requests = writes(kinds()).length
    release()

    await chat.say('more', paths(5, 'g'))
    const [checkpoint] = checkpoints(chat.visible())
    expect(checkpoint).toMatch(new RegExp(`${method}(-prefix)? summary 1`))
    expect(writes(kinds())).toHaveLength(requests)
    // What was added after it began is still there word for word.
    expect(chat.visible().join('\n')).toContain(files('f12.txt'))
  })

  it('does not hold the conversation up at the trigger point while it is being written', async () => {
    // The trigger point is passed by about two files; the grace band ends at 11 808.
    const { chat, kinds, release } = await heldRun('handoff', 11, { compactionTrigger: 'tokens', compactionTriggerTokens: 9_000 })
    expect(chat.visible().at(-1)).toBe('assistant: done')
    expect(checkpoints(chat.visible())).toEqual([])
    expect(writes(kinds())).toEqual(['handoff'])
    release()
  })

  it('is thrown away when the history it covers was compacted', async () => {
    const { chat, release } = await heldRun('handoff')
    expect(await Promise.all([chat.compact(), Promise.resolve().then(release)])).toMatchObject([{ kind: 'success' }, undefined])
    expect(checkpoints(chat.visible())).toHaveLength(1)
    expect(checkpoints(chat.visible())[0]).not.toContain('handoff')
  })

  it('stops when compaction is switched off', async () => {
    const { chat, kinds, set, release } = await heldRun('handoff')
    set({ compactionEnabled: false })
    release()
    await chat.say('more', paths(8, 'g'))
    expect(checkpoints(chat.visible())[0]).toContain('official summary')
    expect(kinds().filter(kind => kind === 'handoff')).toHaveLength(1)
  })
})

describe('repeated reads', () => {
  const lines = (count: number): string => Array.from({ length: count }, (_, at) => `row ${at} and what else stands here`).join('\n')
  const dir = tempDir({
    'same.txt': lines(80),
    'other.txt': lines(80),
    'cut.txt': lines(400),
    'wide.txt': `${lines(40)}\n${'x'.repeat(3_000)}\n`,
    'folded.ts': Array.from({ length: 40 }, (_, at) => `export function f${at}(a: number) {\n  const b = a + ${at}\n  const c = b * 2\n  const d = c - 1\n  return d\n}\n`).join('\n'),
  })
  const results = (visible: string[]): string[] => visible.filter(message => message.startsWith('tool: '))

  /** Of the reads of one turn, in order: which still show the model the same in the next. */
  async function kept(chat: Awaited<ReturnType<typeof mount>>['chat'], reads: (string | Record<string, unknown>)[]): Promise<boolean[]> {
    await chat.say('go', reads)
    const before = results(chat.visible())
    expect(before).toHaveLength(reads.length)
    await chat.say('and now')
    return results(chat.visible()).map((result, at) => result === before[at])
  }

  it.each<[string, Array<[target: string, args: Record<string, unknown>, kept: boolean]>]>([
    ['only the latest read stays', [['other.txt', {}, true], ['same.txt', {}, false], ['same.txt', {}, false], ['same.txt', {}, true]]],
    ['the same lines again are a repeat', [['same.txt:1-20', {}, false], ['same.txt', { offset: 1, limit: 20 }, true]]],
    ['other lines are none', [['same.txt:1-20', {}, true], ['same.txt:41-60', {}, true]]],
    ['other lines, asked for in arguments of their own, are none', [['same.txt', { offset: 1, limit: 20 }, true], ['same.txt', { offset: 41, limit: 20 }, true]]],
    ['the whole file replaces lines read before', [['same.txt:1-20', {}, false], ['same.txt', {}, true]]],
    ['lines do not replace the whole file', [['same.txt', {}, true], ['same.txt:1-20', {}, true]]],
    ['a file shown only up to a limit does not replace its lines', [['cut.txt:350-370', {}, true], ['cut.txt', {}, true]]],
    ['a file shown with bodies left out does not', [['folded.ts:1-20', {}, true], ['folded.ts', {}, true]]],
    ['a file shown with a line cut short does not', [['wide.txt:raw:41-41', {}, true], ['wide.txt:38-41', {}, true], ['wide.txt', {}, true]]],
  ])('%s', async (_case, reads) => {
    const { chat } = await mount(ON, { files: 'disk' })
    expect(await kept(chat, reads.map(([target, args]) => ({ path: path.join(dir, target), ...args })))).toEqual(reads.map(([, , stays]) => stays))
  })

  it('switched off, all of them stay', async () => {
    const { chat } = await mount({ ...ON, compactionDropSupersededReads: false })
    expect(await kept(chat, ['same.txt', 'same.txt'])).toEqual([true, true])
  })

  it('leaves a read alone when the provider would have to read too much again', async () => {
    const { chat } = await mount(ON, { window: 100_000 })
    const reads = ['same.txt', ...paths(12), 'same.txt']
    expect(await kept(chat, reads)).toEqual(reads.map(() => true))
  })
})

describe('the session log', () => {
  it.each([[['handoff']], [['shake', 'handoff']]] as const)('written with %j opens without this plugin, looks the same to the model, and goes on', async (compactionMethods) => {
    const { chat } = await mount({ ...ON, compactionMethods }, { window: 40_000 })
    await chat.say('go', [...paths(30), 'same.txt', 'same.txt'])
    await chat.say('next')
    const { conversation } = await mount({}, { official: true, window: 40_000 })
    const reopened = await conversation(chat.log())
    expect(reopened.visible()).toEqual(chat.visible())
    await reopened.say('go on', paths(40, 'h'))
    expect(reopened.visible().at(-1)).toBe('assistant: done')
    expect(checkpoints(reopened.visible())[0]).toContain('official summary')
  })
})
