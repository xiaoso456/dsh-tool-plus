/** What the preset groups say and offer for each state the host can report. */
import { describe, expect, it } from 'vitest'
import { en, zh, type BashPlusLocaleKey } from '../../src/client/locales.ts'
import {
  presetDiffRow,
  presetName,
  presetNames,
  presetNeedsAttention,
  presetNeedsConfirm,
  presetResultText,
  presetsWithoutOurCompaction,
  presetSwitchable,
  presetSwitchLabel,
  presetUpdateTitle,
  presetView,
} from '../../src/client/preset-panel.ts'
import type { PresetStatusValue } from '../../src/rpc/presets.ts'

/** Shows which text was chosen, whatever its wording. */
const t = (key: string): string => key

const status = (over: Partial<PresetStatusValue> = {}): PresetStatusValue => ({
  id: 'tool-plus-standard', own: true, builtIn: false, userMade: false, health: 'ok', on: true, official: [], ourCompaction: true, edited: false, outdated: false, changes: [], ...over,
})
const other = (over: Partial<PresetStatusValue> = {}): PresetStatusValue => status({ id: 'writer', own: false, ...over })

describe('a preset', () => {
  it.each<[string, PresetStatusValue, ReturnType<typeof presetView>, { asks?: boolean; attention?: boolean }]>([
    ['ours, in order', status(), { tone: 'ok', status: 'presetOk' }, {}],
    ['ours, the official one moved on', status({ outdated: true }), { tone: 'warn', status: 'presetOfficialUpdated', action: 'update' }, { attention: true }],
    ['ours, changed by the user', status({ outdated: true, edited: true }), { tone: 'info', status: 'presetDiffers', action: 'update' }, { asks: true }],
    // Repairing keeps the user's changes, so it goes before the update that would not.
    ['ours, with official parts back in', status({ outdated: true, edited: true, official: ['tool-fs', 'compaction'] }), { tone: 'warn', status: 'presetPartlyOfficial', action: 'sync' }, { attention: true }],
    ['ours, not mountable', status({ health: 'broken', reason: 'why' }), { tone: 'error', status: 'presetBroken', detail: 'why' }, { attention: true }],
    ['ours, not mountable but outdated', status({ health: 'broken', reason: 'why', outdated: true }), { tone: 'error', status: 'presetBroken', detail: 'why', action: 'update' }, { attention: true }],
    ['ours, garbled', status({ health: 'unreadable', edited: true, outdated: true }), { tone: 'error', status: 'presetUnreadable', action: 'update' }, { asks: true, attention: true }],
    ['ours, not declared', status({ health: 'missing', on: false }), { tone: 'error', status: 'presetMissing', detail: 'presetMissingDetail' }, { attention: true }],
    // Official tools are what an unswitched preset is supposed to have.
    ['another, switched off', other({ on: false, official: ['tool-bash'] }), {}, {}],
    ['another, switched on', other(), {}, {}],
    ['another, written by the user', other({ userMade: true }), { status: 'presetUserMade' }, {}],
    // It could be repaired or updated, but DSH's own are only ever given back.
    ['built into DSH, switched on by an earlier version', other({ id: 'standard', builtIn: true, outdated: true, official: ['compaction'], ourCompaction: false }), { tone: 'info', status: 'presetBuiltIn' }, {}],
    ['another, its original moved on', other({ outdated: true }), { tone: 'warn', status: 'presetOriginalUpdated', action: 'update' }, { attention: true }],
  ])('%s', (_case, preset, view, { asks = false, attention = false }) => {
    const shown = presetView(t, preset)
    expect(shown).toEqual(view)
    expect(presetNeedsConfirm(preset, shown.action)).toBe(asks)
    expect(presetNeedsAttention(t, preset)).toBe(attention)
  })

  it('has a switch only when it is not ours and its content can be read', () => {
    expect([status(), other(), other({ health: 'broken' }), other({ health: 'unreadable' })].map(presetSwitchable)).toEqual([false, true, true, false])
  })

  it('goes by its own name, else by the one DSH shows for it, else by its id', () => {
    expect([{ id: 'standard', name: 'Mine' }, { id: 'standard' }, { id: 'toString' }].map(preset => presetName(t, preset))).toEqual(['Mine', 'presetNameStandard', 'toString'])
  })
})

it('presets the compaction settings miss are split by whether a repair helps', () => {
  const official = status({ id: 'a', ourCompaction: false, official: ['compaction'] })
  const unmatched = other({ id: 'b', ourCompaction: false })
  const builtIn = other({ id: 'standard', builtIn: true, ourCompaction: false, official: ['compaction'] })
  const presets = [status(), official, unmatched, builtIn, other({ id: 'c', on: false, ourCompaction: false, official: ['compaction'] })]
  expect(presetsWithoutOurCompaction(presets)).toEqual({ fixable: [official], other: [unmatched] })
})

it('a change shows which side is missing', () => {
  expect([
    { kind: 'changed', row: 'a', path: 'config.x', now: '1', next: '2' },
    { kind: 'removed', row: 'a', path: 'y', now: '1' },
    { kind: 'added', row: 'a', path: 'z', next: '1' },
    { kind: 'added', row: 'b', path: '' },
    { kind: 'removed', row: 'c', path: '' },
  ].map(change => presetDiffRow(t, change as Parameters<typeof presetDiffRow>[1]))).toEqual([
    { item: 'a.config.x', now: '1', next: '2' },
    { item: 'a.y', now: '1', next: 'presetDiffRemoved' },
    { item: 'a.z', now: 'presetDiffAbsent', next: '1' },
    { item: 'b', now: 'presetDiffAbsent', next: 'presetDiffAdded' },
    { item: 'c', now: 'presetDiffPresent', next: 'presetDiffRemoved' },
  ])
})

it.each([['zh', zh], ['en', en]])('every placeholder is filled in %s', (_language, dictionary) => {
  const text = (key: BashPlusLocaleKey): string => dictionary[key]
  const preset = other({ name: 'Writer', official: ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search', 'compaction'] })
  const done = { ok: true, changed: true }
  const said = [
    presetView(text, preset).status!,
    presetSwitchLabel(text, preset),
    presetUpdateTitle(text, preset),
    presetNames(text, 'compactionPresetsMissed', [preset, preset]),
    presetNames(text, 'compactionPresetsUnmatched', [preset]),
    presetResultText(text, preset, 'sync', done),
    presetResultText(text, preset, 'update', done),
    presetResultText(text, preset, 'update', { ...done, backupPath: 'C:\\p\\cordis.patch.yml.bak-1' }),
    presetResultText(text, preset, 'update', { ok: false, changed: false }),
    presetResultText(text, preset, 'update', { ok: false, changed: false, reason: 'why $& not' }),
  ]
  for (const line of said) expect(line).toMatch(/^[^{}]+$/)
  expect(said.at(-3)).toMatch(/ cordis\.patch\.yml\.bak-1$/)
  expect(said.at(-1)).toContain('why $& not')
})
