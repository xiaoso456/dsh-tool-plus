/** What the preset panel can ask the host for, run against a config editor that keeps state like the real one. */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { applyPresetAction, comparePresetAgainstTemplate, listPresetStatuses, type ConfigEditorLike } from '../../src/host/preset-host.ts'
import type { PresetRow } from '../../src/presets/rows.ts'

const row = (id: string, extra: Record<string, unknown> = {}): PresetRow => ({ id, name: `@deepseek-ai/dsh-${id}`, ...extra })
const DOC_ROW = { id: 'tool-plus', name: '@xiaoso/dsh-tool-plus', disabled: true }

/** The official presets of this environment. Each ships one row the bundled copies do not know yet. */
const STANDARD = [row('persona'), row('tool-bash'), row('tool-pwsh'), row('tool-fs'), row('tool-fs-search'), row('new-in-standard')]
const PTC = [row('persona'), row('tool-bash'), row('tool-pwsh'), row('tool-fs'), row('tool-fs-search'), row('new-in-ptc')]
/** What this plugin bundles for its own two. */
const OUR_STANDARD = [row('persona'), DOC_ROW, row('tool-pwsh', { disabled: true })]
const OUR_PTC = [...OUR_STANDARD, row('code-mode')]
/** A user's own version, with official tool rows back in every state that leaves them mounted. */
const EDITED = [
  row('persona', { text: 'mine' }),
  row('tool-fs-search', { disabled: false }),
  row('tool-bash', { disabled: { __jsExpr: "process.platform === 'win32'" } }),
  { id: 'group', name: 'cordis:group', group: true, config: [row('tool-fs')] },
]

const OURS = 'tool-plus-standard'

interface FakeRow { bundled: Record<string, unknown>; override?: Record<string, unknown> }
interface DeploymentOptions {
  /** `config.plugins` the user wrote over a preset. */
  overrides?: Record<string, unknown>
  official?: Record<string, unknown>
  roster?: () => Promise<{ id: string; name?: string; broken?: string }[]>
}

const scratch = mkdtempSync(join(tmpdir(), 'tp-presets-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** A deployment whose config editor stores what it is given, and forgets an override that equals the bundled config. */
function deployment({ overrides = {}, official = { standard: STANDARD, ptc: PTC }, roster }: DeploymentOptions = {}) {
  const declared = { ...official, [OURS]: OUR_STANDARD, 'tool-plus-ptc': OUR_PTC }
  const rows = new Map<string, FakeRow>(Object.entries(declared).map(([id, plugins]) => {
    const bundled = { id, name: `${id} (display)`, order: 1, plugins }
    return [`preset-${id}`, { bundled, ...(id in overrides ? { override: { ...bundled, plugins: overrides[id] } } : {}) }]
  }))
  const documentPath = join(mkdtempSync(join(scratch, 'profile-')), 'cordis.patch.yml')
  let writes = 0
  const editor: ConfigEditorLike = {
    documentPath,
    configuration: () => [...rows].map(([id, { bundled, override }]) => (
      { entry: { options: { id, config: override ?? bundled } }, inherited: bundled, override: override ?? {} })),
    edit: async (entry, change) => {
      const target = rows.get(entry.options.id)!
      const next = change(target.override ?? target.bundled, target.bundled)
      writes += 1
      if (next === target.bundled) delete target.override
      else target.override = next
      writeFileSync(documentPath, JSON.stringify(next))
    },
  }
  const services: Record<string, unknown> = { configEditor: editor, ...(roster === undefined ? {} : { agentPresets: { list: roster } }) }
  return {
    ctx: { get: (name: string) => services[name] },
    services,
    editor,
    documentPath,
    rows,
    writes: () => writes,
    override: (id: string) => rows.get(`preset-${id}`)!.override,
  }
}

describe('applying an action', () => {
  it.each([
    ['upgrade', undefined, ['tool-bash', 'tool-fs-search'], [
      EDITED[0], row('tool-fs-search', { disabled: true }), row('tool-bash', { disabled: true }), EDITED[3],
    ]],
    ['align', 'tool-plus-ptc', [], OUR_PTC],
    ['align', OURS, [], undefined],
    ['revert', undefined, [], undefined],
    ['rebase', undefined, [], [row('persona'), DOC_ROW, row('tool-pwsh', { disabled: true }), row('new-in-standard')]],
  ] as const)('%s (%s) writes the result once and leaves a second run nothing to do', async (action, template, changes, plugins) => {
    const host = deployment({ overrides: { [OURS]: EDITED } })
    expect(await applyPresetAction(host.ctx, OURS, action, template)).toEqual({ ok: true, changed: true, changes })
    // An override replaces the whole config, so the identity has to be restated with the plugins.
    expect(host.override(OURS)).toEqual(plugins && { id: OURS, name: `${OURS} (display)`, order: 1, plugins })

    // Every edit rewrites the profile and reloads it, even with the same content.
    expect(await applyPresetAction(host.ctx, OURS, action, template)).toEqual({ ok: true, changed: false, changes: [] })
    expect(host.writes()).toBe(1)
  })

  it('follows the official preset each of ours is based on', async () => {
    const host = deployment()
    await applyPresetAction(host.ctx, 'tool-plus-ptc', 'rebase')
    expect((host.override('tool-plus-ptc')!.plugins as PresetRow[]).map(item => item.id)).toEqual(['persona', 'tool-plus', 'tool-pwsh', 'new-in-ptc'])
  })

  it.each([
    ['ours in place of the official compaction', ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner'],
      ['@xiaoso/dsh-tool-plus/compaction', '@xiaoso/dsh-tool-plus/tool-result-pruner'], true],
    // Half of a pair would work on the same history by two sets of rules.
    ['the official compaction when a part of it goes by a new name', ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-pruner-renamed'],
      ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-pruner-renamed'], false],
  ])('mounts %s', async (_case, [engine, pruner], modules, connected) => {
    const group = (names: readonly (string | undefined)[]) => ({
      id: 'compaction', name: 'cordis:group', group: true,
      config: [{ id: 'compaction-basic', name: names[0], config: { headroomTokens: 1 } }, row('command-compact'), { id: 'tool-result-pruner', name: names[1] }],
    })
    const host = deployment({ official: { standard: [...STANDARD, group([engine, pruner])], ptc: PTC } })
    await applyPresetAction(host.ctx, OURS, 'rebase')
    expect((host.override(OURS)!.plugins as PresetRow[]).at(-1)).toEqual(group(modules))
    expect((await listPresetStatuses(host.ctx)).presets.find(({ id }) => id === OURS)).toMatchObject({ ourCompaction: connected })
  })

  it('switches conflicting rows off in someone else\'s preset, and nothing more', async () => {
    const host = deployment({ roster: async () => [{ id: 'standard' }] })
    expect(await applyPresetAction(host.ctx, 'standard', 'upgrade')).toMatchObject({ changed: true, changes: ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search'] })
    for (const action of ['align', 'revert', 'rebase'] as const) {
      expect(await applyPresetAction(host.ctx, 'standard', action, OURS)).toMatchObject({ ok: false })
    }
    expect(host.writes()).toBe(1)
  })

  it.each<[string, DeploymentOptions, Parameters<typeof applyPresetAction> extends [unknown, ...infer Rest] ? Rest : never, string]>([
    ['an unknown preset', {}, ['nope', 'upgrade'], 'nope'],
    ['a list it cannot read', { overrides: { [OURS]: 'nonsense' } }, [OURS, 'upgrade'], 'not a readable row list'],
    ['a template it does not ship', {}, [OURS, 'align', 'standard'], 'template'],
    ['an official preset that is not there', { official: {} }, [OURS, 'rebase'], 'standard is not declared'],
    ['an official preset that changed shape', { official: { standard: STANDARD.filter(item => item.id !== 'tool-fs') } }, [OURS, 'rebase'], 'tool-fs'],
  ])('refuses %s, says why and writes nothing', async (_case, options, args, reason) => {
    const host = deployment(options)
    expect(await applyPresetAction(host.ctx, ...args)).toMatchObject({ ok: false, changed: false, reason: expect.stringContaining(reason) })
    expect(host.writes()).toBe(0)
  })

  it('reports a profile it cannot edit, and an editor that refuses', async () => {
    const host = deployment({ overrides: { [OURS]: EDITED } })
    host.editor.edit = async () => { throw new Error('overridden by a home patch') }
    expect(await applyPresetAction(host.ctx, OURS, 'revert')).toMatchObject({ ok: false, reason: 'overridden by a home patch' })
    host.rows.delete(`preset-${OURS}`)
    expect(await applyPresetAction(host.ctx, OURS, 'revert')).toMatchObject({ ok: false, reason: expect.stringContaining('no addressable row') })
    delete host.services.configEditor
    expect(await applyPresetAction(host.ctx, OURS, 'revert')).toMatchObject({ ok: false, reason: expect.stringContaining('no editable profile') })
  })

  it('keeps a copy of the profile from before its first change', async () => {
    const host = deployment({ overrides: { [OURS]: EDITED } })
    writeFileSync(host.documentPath, 'the original')
    const first = await applyPresetAction(host.ctx, OURS, 'upgrade')
    const second = await applyPresetAction(host.ctx, OURS, 'revert')
    expect(second.backupPath).toBe(first.backupPath)
    expect(readFileSync(first.backupPath!, 'utf8')).toBe('the original')
    expect(existsSync(host.documentPath)).toBe(true)
  })
})

describe('listing presets', () => {
  it('puts ours first and says what each one needs', async () => {
    const host = deployment({
      overrides: { [OURS]: EDITED },
      roster: async () => [{ id: 'standard', name: 'Standard' }, { id: 'tool-plus-ptc', broken: 'cannot be resolved' }, { id: OURS }],
    })
    const mine = { source: 'ours', unrecognized: false, followOfficial: true }
    expect(await listPresetStatuses(host.ctx)).toMatchObject({
      writable: true,
      templates: [{ id: OURS, name: `${OURS} (display)` }, { id: 'tool-plus-ptc', name: 'tool-plus-ptc (display)' }],
      presets: [
        { ...mine, id: OURS, entryId: `preset-${OURS}`, conflicts: ['tool-bash', 'tool-fs-search'], customized: true },
        { ...mine, id: 'tool-plus-ptc', conflicts: [], customized: false, broken: 'cannot be resolved' },
        { id: 'standard', name: 'Standard', source: 'other', customized: false, followOfficial: false },
      ],
    })

    await applyPresetAction(host.ctx, OURS, 'rebase')
    expect((await listPresetStatuses(host.ctx)).presets[0]).toMatchObject({ conflicts: [], customized: true, followOfficial: false })
  })

  it('still lists ours when the registry fails or the profile cannot be edited', async () => {
    const host = deployment({ roster: async () => { throw new Error('offline') } })
    expect((await listPresetStatuses(host.ctx)).presets.map(({ id, unrecognized }) => [id, unrecognized])).toEqual([[OURS, false], ['tool-plus-ptc', false]])
    delete host.services.configEditor
    const list = await listPresetStatuses(host.ctx)
    expect(list.writable).toBe(false)
    expect(list.presets.map(({ id, unrecognized }) => [id, unrecognized])).toEqual([[OURS, true], ['tool-plus-ptc', true]])
  })
})

describe('comparing with a template', () => {
  it('lists every difference down to the leaf, yours first', async () => {
    const host = deployment({
      official: {},
      overrides: {
        [OURS]: [
          row('persona', { disabled: 'false', config: { models: [{ id: 'a' }], only: 1 } }),
          { id: 'group', name: 'cordis:group', group: true, config: [row('child')] },
          row('tool-bash'),
        ],
      },
    })
    host.rows.get('preset-tool-plus-ptc')!.bundled.plugins = [
      row('tool-bash', { disabled: { __jsExpr: 'windows' } }),
      { id: 'group', name: 'cordis:group', group: true, config: [row('child', { disabled: true })] },
      row('persona', { disabled: false, config: { models: [{ id: 'b' }] } }),
      row('extra'),
    ]
    expect(await comparePresetAgainstTemplate(host.ctx, OURS, 'tool-plus-ptc')).toEqual({
      presetId: OURS,
      templateId: 'tool-plus-ptc',
      status: 'ok',
      conflicts: ['tool-bash'],
      items: [
        { kind: 'changed', row: 'persona', path: 'disabled', yours: '"false"', template: 'false' },
        { kind: 'changed', row: 'persona', path: 'config.models[0].id', yours: '"a"', template: '"b"' },
        { kind: 'only-yours', row: 'persona', path: 'config.only', yours: '1' },
        { kind: 'only-template', row: 'group/child', path: 'disabled', template: 'true' },
        { kind: 'only-template', row: 'tool-bash', path: 'disabled', template: '!!js windows' },
        { kind: 'row-only-template', row: 'extra', path: '' },
      ],
    })
  })

  it('finds none in an untouched preset, and does not guess at one it cannot read', async () => {
    const host = deployment({ overrides: { 'tool-plus-ptc': [{ id: 'no-name' }] } })
    expect(await comparePresetAgainstTemplate(host.ctx, OURS, OURS)).toMatchObject({ status: 'ok', items: [] })
    for (const [preset, template] of [['tool-plus-ptc', OURS], ['nope', OURS], [OURS, 'nope']] as const) {
      expect(await comparePresetAgainstTemplate(host.ctx, preset, template)).toMatchObject({ status: 'unreadable', items: [] })
    }
  })
})
