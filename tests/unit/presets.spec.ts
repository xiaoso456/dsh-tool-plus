/** What the preset panel can ask the host for, run against a config editor that keeps state like the real one. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { applyPresetAction, listPresetStatuses, type ConfigEditorLike } from '../../src/host/preset-host.ts'
import type { PresetRow } from '../../src/presets/rows.ts'
import type { PresetActionValue, PresetStatusValue } from '../../src/rpc/presets.ts'

const row = (id: string, extra: Record<string, unknown> = {}): PresetRow => ({ id, name: `@deepseek-ai/dsh-${id}`, ...extra })
const group = (id: string, config: PresetRow[], extra: Record<string, unknown> = {}): PresetRow => ({ id, name: 'cordis:group', group: true, ...extra, config })
const compaction = (engine: string, pruner: string): PresetRow => group('compaction', [
  { id: 'compaction-basic', name: engine, config: { headroomTokens: 1 } }, row('command-compact'), { id: 'tool-result-pruner', name: pruner },
])
const OFFICIAL_COMPACTION = compaction('@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner')
const OUR_COMPACTION = compaction('@xiaoso/dsh-tool-plus/compaction', '@xiaoso/dsh-tool-plus/tool-result-pruner')
const DOC_ROW = { id: 'tool-plus', name: '@xiaoso/dsh-tool-plus', disabled: true }

const ON_WINDOWS = { __jsExpr: "process.platform !== 'win32'" }
const OFFICIAL_TOOLS = [row('tool-bash'), row('tool-pwsh', { disabled: ON_WINDOWS }), row('tool-fs', { config: { x: 1 } }), row('tool-fs-search', { disabled: false })]
const TOOLS_OFF = [
  row('tool-bash', { disabled: true }), row('tool-pwsh', { disabled: true }), row('tool-fs', { config: { x: 1 }, disabled: true }), row('tool-fs-search', { disabled: true }),
]
const standard = (...extra: PresetRow[]): PresetRow[] => [row('persona'), ...OFFICIAL_TOOLS, OFFICIAL_COMPACTION, ...extra]
/** What following `standard()` makes of our own preset. */
const derived = (...extra: PresetRow[]): PresetRow[] => [row('persona'), DOC_ROW, row('tool-pwsh', { disabled: true }), OUR_COMPACTION, ...extra]

const OURS = 'tool-plus-standard'
/** A preset another plugin brought, much like the official one. */
const PACKAGED = 'acme'
/** The user's own preset; its author named and nested the tool rows as they liked. */
const THEIRS = 'writer'
const theirs = (text = 'write well'): PresetRow[] => [
  row('persona', { config: { text } }),
  { id: 'shell', name: '@deepseek-ai/dsh-tool-bash' },
  group('files', [{ name: '@deepseek-ai/dsh-tool-fs' }, row('tool-web')]),
  group('unused', [row('tool-fs-search')], { disabled: true }),
  OFFICIAL_COMPACTION,
]
const adopted = (text?: string): PresetRow[] => [
  row('persona', { config: { text: text ?? 'write well' } }),
  { id: 'shell', name: '@deepseek-ai/dsh-tool-bash', disabled: true },
  group('files', [{ name: '@deepseek-ai/dsh-tool-fs', disabled: true }, row('tool-web')]),
  group('unused', [row('tool-fs-search')], { disabled: true }),
  OUR_COMPACTION,
]

const BUILT_IN = ['standard', 'ptc', 'minimal', 'chat']

interface FakeRow { declared: Record<string, unknown>; override?: Record<string, unknown>; inserted: boolean }

const scratch = mkdtempSync(join(tmpdir(), 'tp-presets-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** A deployment whose config editor stores what it is given, and forgets an override that equals the declared config. */
function deployment(presets: Record<string, unknown> = {}, broken: Record<string, string> = {}) {
  const declared = { standard: standard(), ptc: standard(), [PACKAGED]: standard(), [OURS]: derived(), 'tool-plus-ptc': derived(), ...presets }
  const rows = new Map<string, FakeRow>()
  const declare = (id: string, plugins: unknown): void => {
    // DSH leaves its own without a name; its client knows them by id.
    const name = BUILT_IN.includes(id) ? {} : { name: `${id} (display)` }
    rows.set(`preset-${id}`, { ...rows.get(`preset-${id}`), declared: { id, ...name, order: 1, plugins }, inserted: id === THEIRS })
  }
  for (const [id, plugins] of Object.entries(declared)) if (plugins !== undefined) declare(id, plugins)
  const documentPath = join(mkdtempSync(join(scratch, 'profile-')), 'cordis.patch.yml')
  let writes = 0
  const editor: ConfigEditorLike = {
    documentPath,
    configuration: () => [...rows].map(([id, { declared, override, inserted }]) => (
      { entry: { options: { id, config: structuredClone(override ?? declared) } }, inherited: structuredClone(declared), inserted })),
    edit: async (entry, change) => {
      const target = rows.get(entry.options.id)!
      const next = change(structuredClone(target.override ?? target.declared), structuredClone(target.declared))
      writes += 1
      if (isDeepStrictEqual(next, target.declared)) delete target.override
      else target.override = structuredClone(next)
      writeFileSync(documentPath, JSON.stringify([...rows]))
    },
  }
  const services: Record<string, unknown> = {
    configEditor: editor,
    agentPresets: { list: async () => Object.keys(declared).map(id => ({ id, ...(id in broken ? { broken: broken[id] } : {}) })) },
  }
  const ctx = { get: (name: string) => services[name] }
  return {
    ctx,
    services,
    editor,
    documentPath,
    rows,
    /** The package (or the user) publishes another version of a preset. */
    declare,
    /** The user edits the preset in their profile. */
    edit: (id: string, change: (plugins: PresetRow[]) => unknown) => {
      const target = rows.get(`preset-${id}`)!
      const config = structuredClone(target.override ?? target.declared)
      target.override = { ...config, plugins: change(config.plugins as PresetRow[]) }
    },
    writes: () => writes,
    override: (id: string) => rows.get(`preset-${id}`)!.override,
    /** The rows of a preset that take part, without the inert mark we may leave at the end. */
    plugins: (id: string) => {
      const { declared, override } = rows.get(`preset-${id}`)!
      return ((override ?? declared).plugins as PresetRow[]).filter(item => item.id !== 'tool-plus-stamp')
    },
    apply: (id: string, action: PresetActionValue) => applyPresetAction(ctx, id, action),
    status: async (id: string): Promise<PresetStatusValue | undefined> => (await listPresetStatuses(ctx)).presets.find(preset => preset.id === id),
  }
}

const addNote = (plugins: PresetRow[]): PresetRow[] => [...plugins, row('my-note')]

describe('using our tools in another preset', () => {
  it.each([
    ['a preset like the official one', PACKAGED, [row('persona'), ...TOOLS_OFF, OUR_COMPACTION]],
    ['a preset with renamed and nested rows', THEIRS, adopted()],
  ])('replaces the tools and the compaction of %s, and gives them back', async (_case, id, expected) => {
    const host = deployment({ [THEIRS]: theirs() })
    expect(await host.status(id)).toMatchObject({ on: false, edited: false, outdated: false, changes: [] })

    expect(await host.apply(id, 'sync')).toEqual({ ok: true, changed: true })
    expect(host.plugins(id)).toEqual(expected)
    // An override replaces the whole config, so the identity has to be restated with the plugins.
    expect(host.override(id)).toMatchObject({ id, name: `${id} (display)`, order: 1 })
    expect(await host.status(id)).toMatchObject({ on: true, official: [], ourCompaction: true, edited: false, outdated: false, changes: [] })

    expect(await host.apply(id, 'release')).toEqual({ ok: true, changed: true })
    expect(host.override(id)).toBeUndefined()
  })

  it('keeps what the user changed, both ways', async () => {
    const host = deployment()
    host.edit(PACKAGED, addNote)
    const before = host.override(PACKAGED)
    await host.apply(PACKAGED, 'sync')
    expect(host.plugins(PACKAGED)).toEqual([row('persona'), ...TOOLS_OFF, OUR_COMPACTION, row('my-note')])
    await host.apply(PACKAGED, 'release')
    expect(host.override(PACKAGED)).toEqual(before)

    // The same when the change came after the switch.
    host.rows.get(`preset-${PACKAGED}`)!.override = undefined
    await host.apply(PACKAGED, 'sync')
    host.edit(PACKAGED, addNote)
    await host.apply(PACKAGED, 'release')
    expect(host.plugins(PACKAGED)).toEqual(standard(row('my-note')))
  })

  // An override is a full copy: without care it would pin the preset to the version it was made from.
  it('goes back to the preset as it is now, not as it was', async () => {
    const host = deployment({ [THEIRS]: theirs() })
    await host.apply(THEIRS, 'sync')
    host.declare(THEIRS, theirs('write better'))
    expect(await host.status(THEIRS)).toMatchObject({
      on: true, edited: false, outdated: true, changes: [{ kind: 'changed', row: 'persona', path: 'config.text', now: '"write well"', next: '"write better"' }],
    })
    await host.apply(THEIRS, 'release')
    expect(host.override(THEIRS)).toBeUndefined()

    await host.apply(THEIRS, 'sync')
    host.declare(THEIRS, theirs('write best'))
    await host.apply(THEIRS, 'update')
    expect(host.plugins(THEIRS)).toEqual(adopted('write best'))
    expect(await host.status(THEIRS)).toMatchObject({ edited: false, outdated: false })
  })

  it('leaves the compaction alone when a part of it goes by a new name', async () => {
    const renamed = compaction('@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-pruner-renamed')
    const host = deployment({ [THEIRS]: [row('tool-bash'), renamed] })
    await host.apply(THEIRS, 'sync')
    expect(host.plugins(THEIRS)).toEqual([row('tool-bash', { disabled: true }), renamed])
    expect(await host.status(THEIRS)).toMatchObject({ on: true, official: [], ourCompaction: false })
  })
})

describe('our own presets', () => {
  it('follow the official preset each is based on, once it changes', async () => {
    const host = deployment()
    expect(await host.status(OURS)).toMatchObject({ on: true, edited: false, outdated: false })
    host.declare('ptc', standard(row('new-in-ptc')))
    // What the user did to the official one stays there.
    host.edit('ptc', addNote)
    expect(await host.status(OURS)).toMatchObject({ outdated: false })
    expect(await host.status('tool-plus-ptc')).toMatchObject({ edited: false, outdated: true, changes: [{ kind: 'added', row: 'new-in-ptc', path: '' }] })
    expect(await host.apply('tool-plus-ptc', 'update')).toEqual({ ok: true, changed: true })
    expect(host.plugins('tool-plus-ptc')).toEqual(derived(row('new-in-ptc')))
    expect(await host.status('tool-plus-ptc')).toMatchObject({ edited: false, outdated: false })
  })

  it('can be repaired without losing the user\'s changes', async () => {
    const host = deployment()
    host.edit(OURS, plugins => [...plugins.filter(item => item.id !== 'compaction'), row('tool-bash'), OFFICIAL_COMPACTION, row('my-note')])
    expect(await host.status(OURS)).toMatchObject({ on: true, official: ['tool-bash', 'compaction'], ourCompaction: false, edited: true })
    await host.apply(OURS, 'sync')
    expect(host.plugins(OURS).slice(-3)).toEqual([row('tool-bash', { disabled: true }), OUR_COMPACTION, row('my-note')])
    expect(await host.status(OURS)).toMatchObject({ official: [], ourCompaction: true, edited: true, outdated: true })
  })

  it.each([
    ['readable', addNote],
    ['no longer a list of rows', () => 'nonsense'],
  ])('go back to the shipped version from an edited one that is %s, with a copy of the profile', async (_case, change) => {
    const host = deployment()
    host.edit(OURS, change)
    writeFileSync(host.documentPath, 'first')
    expect(await host.status(OURS)).toMatchObject({ edited: true, outdated: true })
    const first = await host.apply(OURS, 'update')
    expect(host.override(OURS)).toBeUndefined()
    expect(readFileSync(first.backupPath!, 'utf8')).toBe('first')

    // Each copy holds what the write it belongs to replaced.
    host.edit(OURS, change)
    writeFileSync(host.documentPath, 'second')
    const second = await host.apply(OURS, 'update')
    expect(readFileSync(first.backupPath!, 'utf8')).toBe('first')
    expect(readFileSync(second.backupPath!, 'utf8')).toBe('second')
  })

  it('fall back to the shipped version when the official one cannot be followed', async () => {
    const host = deployment({ standard: standard().filter(item => item.id !== 'tool-fs') })
    expect(await host.status(OURS)).toMatchObject({ outdated: false })
    host.edit(OURS, addNote)
    await host.apply(OURS, 'update')
    expect(host.override(OURS)).toBeUndefined()
  })
})

describe('the presets built into DSH', () => {
  it('are neither listed nor changed, whatever they mount and however the user named them', async () => {
    const host = deployment({ minimal: standard() })
    host.edit('standard', addNote)
    Object.assign(host.override('standard')!, { name: 'Mine' })
    for (const id of BUILT_IN) expect(await host.status(id)).toBeUndefined()
    for (const action of ['sync', 'update'] as const) expect(await host.apply('standard', action)).toMatchObject({ ok: false, changed: false })
    expect(host.writes()).toBe(0)
  })

  // Earlier versions of this plugin could switch the tools of any preset.
  it('can be given back when an earlier version changed them, the user\'s changes kept', async () => {
    const host = deployment()
    host.edit('standard', plugins => plugins.map(item => OFFICIAL_TOOLS.some(({ id }) => id === item.id) ? { ...item, disabled: true } : item))
    host.edit('ptc', plugins => addNote([...plugins.filter(item => !OFFICIAL_TOOLS.some(({ id }) => id === item.id)), ...TOOLS_OFF]))
    expect((await listPresetStatuses(host.ctx)).presets.filter(({ builtIn }) => builtIn).map(({ id, on }) => [id, on])).toEqual([['standard', true], ['ptc', true]])

    for (const id of ['standard', 'ptc']) {
      expect(await host.apply(id, 'release')).toEqual({ ok: true, changed: true })
      expect(await host.status(id)).toBeUndefined()
    }
    expect(host.override('standard')).toBeUndefined()
    expect(host.plugins('ptc')).toEqual([row('persona'), OFFICIAL_COMPACTION, ...OFFICIAL_TOOLS, row('my-note')])
  })
})

describe('writing', () => {
  it.each<[PresetActionValue, string]>([['sync', PACKAGED], ['release', PACKAGED], ['update', OURS]])('does nothing the second time (%s)', async (action, id) => {
    const host = deployment()
    if (action === 'release') await host.apply(id, 'sync')
    else host.edit(id, addNote)
    const before = host.writes()
    expect(await host.apply(id, action)).toMatchObject({ ok: true, changed: true })
    // Every edit rewrites the profile and reloads it, even with the same content.
    expect(await host.apply(id, action)).toEqual({ ok: true, changed: false })
    expect(host.writes()).toBe(before + 1)
  })

  it('keeps a change made between the plan and the write', async () => {
    const host = deployment()
    const { edit } = host.editor
    host.editor.edit = async (entry, change) => {
      host.edit(PACKAGED, addNote)
      await edit(entry, change)
    }
    await host.apply(PACKAGED, 'sync')
    expect(host.plugins(PACKAGED).at(-1)).toEqual(row('my-note'))
  })

  it.each<[string, Record<string, unknown>, string, PresetActionValue, string]>([
    ['an unknown preset', {}, 'nope', 'sync', 'nope'],
    ['a list it cannot read', { [THEIRS]: 'nonsense' }, THEIRS, 'sync', 'not a readable row list'],
    ['to put our tools into a built-in preset', {}, 'standard', 'sync', 'built into DSH'],
    ['to update a built-in preset', {}, 'ptc', 'update', 'built into DSH'],
    ['to take our own tools out of our own preset', {}, OURS, 'release', 'ships with the plugin'],
    ['a preset this profile does not declare', { [OURS]: undefined }, OURS, 'sync', 'no row preset-tool-plus-standard'],
  ])('refuses %s, says why and writes nothing', async (_case, presets, id, action, reason) => {
    const host = deployment(presets)
    expect(await host.apply(id, action)).toMatchObject({ ok: false, changed: false, reason: expect.stringContaining(reason) })
    expect(host.writes()).toBe(0)
    expect(existsSync(host.documentPath)).toBe(false)
  })

  it('passes on why the host refused, and reports a profile that cannot be edited', async () => {
    const host = deployment()
    host.editor.edit = async () => { throw new Error('overridden by a home patch') }
    expect(await host.apply(PACKAGED, 'sync')).toMatchObject({ ok: false, reason: 'overridden by a home patch' })
    delete host.services.configEditor
    expect(await host.apply(PACKAGED, 'sync')).toMatchObject({ ok: false, reason: expect.stringContaining('no editable profile') })
  })
})

describe('the list', () => {
  it('has ours first, then every preset with something to replace', async () => {
    const host = deployment({
      [THEIRS]: theirs(), chat: [row('persona')], 'compaction-only': [OFFICIAL_COMPACTION], empty: [], garbled: 'nonsense', 'tool-plus-ptc': undefined,
    }, { [OURS]: 'cannot be resolved' })
    const { presets, writable } = await listPresetStatuses(host.ctx)
    expect(writable).toBe(true)
    expect(presets.map(({ id, own, userMade, health, on }) => [id, own, userMade, health, on])).toEqual([
      [OURS, true, false, 'broken', true],
      ['tool-plus-ptc', true, false, 'missing', false],
      [PACKAGED, false, false, 'ok', false],
      [THEIRS, false, true, 'ok', false],
      ['compaction-only', false, false, 'ok', false],
      ['garbled', false, false, 'unreadable', false],
    ])
    expect(presets[0]).toMatchObject({ name: `${OURS} (display)`, reason: 'cannot be resolved' })
  })

  it('still has ours when the registry fails or the profile cannot be edited', async () => {
    const host = deployment()
    host.services.agentPresets = { list: async () => { throw new Error('offline') } }
    expect((await listPresetStatuses(host.ctx)).presets.map(({ id, health }) => [id, health])).toEqual([[OURS, 'ok'], ['tool-plus-ptc', 'ok']])
    delete host.services.configEditor
    expect(await listPresetStatuses(host.ctx)).toMatchObject({ writable: false, presets: [{ id: OURS }, { id: 'tool-plus-ptc' }] })
  })
})

it('an update is described down to the leaf, what is there today first', async () => {
  const host = deployment({
    [THEIRS]: [
      row('persona', { disabled: false, config: { models: [{ id: 'b' }] } }),
      group('files', [row('tool-fs')]),
      { name: '@acme/added' },
    ],
  })
  host.edit(THEIRS, () => [
    { name: '@acme/removed' },
    group('files', [row('tool-fs', { disabled: true, config: { gone: { __jsExpr: 'windows' } } })]),
    // Loader reads the text "false" as true, so the two must not look alike.
    row('persona', { disabled: 'false', config: { models: [{ id: 'a' }] } }),
  ])
  expect((await host.status(THEIRS))!.changes).toEqual([
    { kind: 'removed', row: '@acme/removed', path: '' },
    { kind: 'removed', row: 'files/tool-fs', path: 'config.gone', now: '!!js windows' },
    { kind: 'changed', row: 'persona', path: 'disabled', now: '"false"', next: 'false' },
    { kind: 'changed', row: 'persona', path: 'config.models[0].id', now: '"a"', next: '"b"' },
    { kind: 'added', row: '@acme/added', path: '' },
  ])
})
