/** What the preset panel offers and says for each state the host can report. */
import { describe, expect, it } from 'vitest'
import {
  presetActionHint,
  presetActionNeedsConfirm,
  presetActionText,
  presetActions,
  presetCompareIndicator,
  presetConfirmText,
  presetDiffRows,
  presetNotes,
  presetPendingText,
  presetResultText,
  presetToolIndicator,
  resolveSelectedPresetId,
  resolveSelectedTemplateId,
} from '../../src/client/preset-panel.ts'
import { en, zh, type BashPlusLocaleKey } from '../../src/client/locales.ts'
import type { PresetCompareValue, PresetStatusValue } from '../../src/rpc/presets.ts'

/** Shows which text was chosen, whatever its wording. */
const t = (key: string): string => key

const status = (over: Partial<PresetStatusValue> = {}): PresetStatusValue => ({
  id: 'tool-plus-standard', entryId: 'preset-tool-plus-standard', source: 'ours',
  conflicts: [], unrecognized: false, customized: false, followOfficial: false, ourCompaction: true, ...over,
})
const compare = (over: Partial<PresetCompareValue> = {}): PresetCompareValue => ({
  presetId: 'a', templateId: 'b', status: 'ok', conflicts: [], items: [], ...over,
})

describe('what is offered', () => {
  it.each<[string, Partial<PresetStatusValue>, boolean, string[]]>([
    ['one of ours', {}, true, ['rebase', 'upgrade', 'align']],
    ['one of ours the user changed', { customized: true }, true, ['rebase', 'upgrade', 'align', 'revert']],
    // Switching rows off needs a readable list; replacing it does not.
    ['one of ours that cannot be read', { unrecognized: true, customized: true }, true, ['rebase', 'align', 'revert']],
    ['someone else\'s', { source: 'other', customized: true }, true, ['upgrade']],
    ['someone else\'s that cannot be read', { source: 'other', unrecognized: true }, true, []],
    ['a preset with no row to edit', { entryId: undefined }, true, []],
    ['a deployment that cannot be edited', { customized: true }, false, []],
  ])('for %s', (_case, over, writable, actions) => {
    expect(presetActions(status(over), writable)).toEqual(actions)
  })

  it('asks before replacing content', () => {
    expect((['upgrade', 'align', 'revert', 'rebase'] as const).filter(presetActionNeedsConfirm)).toEqual(['align', 'revert', 'rebase'])
  })

  it('keeps a selection while it exists, then falls back to the closest match', () => {
    const items = [status({ id: 'standard' }), status({ id: 'tool-plus-ptc' }), status()]
    expect(resolveSelectedPresetId(items, 'standard')).toBe('standard')
    expect(resolveSelectedPresetId(items, 'gone')).toBe('tool-plus-standard')
    expect(resolveSelectedPresetId(items.slice(0, 1), undefined)).toBe('standard')
    expect(resolveSelectedTemplateId(items, 'standard', 'tool-plus-ptc')).toBe('standard')
    expect(resolveSelectedTemplateId(items, 'gone', 'tool-plus-ptc')).toBe('tool-plus-ptc')
    expect(resolveSelectedTemplateId([], 'gone', 'tool-plus-ptc')).toBeUndefined()
  })
})

describe('what is said', () => {
  it('explains why a preset cannot be used or changed', () => {
    expect(presetNotes(t, status())).toEqual([])
    expect(presetNotes(t, status({ customized: true }), false)).toEqual(['presetNoteNoProfile', 'presetNoteCustomized'])
    expect(presetNotes(t, status({ broken: 'x', unrecognized: true }))).toEqual(['presetNoteBroken'])
    expect(presetNotes(t, status({ unrecognized: true, entryId: undefined }))).toEqual(['presetNoteUnrecognized', 'presetNoteNoRow'])
    expect(presetNotes(t, status({ source: 'other', customized: true }))).toEqual(['presetNoteOther'])
  })

  it('mentions pending work only when there is some', () => {
    expect(presetPendingText(t, status())).toBeNull()
    expect(presetPendingText(t, status({ conflicts: ['tool-fs'] }))).toBe('presetPendingRows')
  })

  it('marks loading, unreadable, differing and matching presets apart', () => {
    const tones = [null, compare({ status: 'unreadable' }), compare({ conflicts: ['tool-fs'], items: [{ kind: 'row-only-yours', row: 'x', path: '' }] }), compare()]
    expect(tones.map(value => presetToolIndicator(t, value).tone)).toEqual(['warn', 'error', 'warn', 'ok'])
    expect(tones.map(value => presetCompareIndicator(t, value).tone)).toEqual(['warn', 'error', 'warn', 'ok'])
  })

  it('shows which side of a difference is missing', () => {
    expect(presetDiffRows(t, compare({
      items: [
        { kind: 'changed', row: 'a', path: 'config.x', yours: '1', template: '2' },
        { kind: 'only-yours', row: 'a', path: 'y', yours: '1' },
        { kind: 'row-only-template', row: 'b', path: '' },
      ],
    }))).toEqual([
      { path: 'a.config.x', yours: '1', template: '2' },
      { path: 'a.y', yours: '1', template: 'presetDiffAbsent' },
      { path: 'b', yours: 'presetDiffAbsent', template: 'presetDiffWholeRow' },
    ])
  })

  it.each([['zh', zh], ['en', en]])('fills every placeholder in %s', (_language, dictionary) => {
    const text = (key: BashPlusLocaleKey): string => dictionary[key]
    const conflicted = status({ conflicts: ['tool-bash', 'tool-fs'], broken: 'why', customized: true })
    const said = [
      ...presetNotes(text, conflicted),
      presetPendingText(text, conflicted),
      presetToolIndicator(text, compare({ conflicts: ['tool-fs'] })).label,
      presetCompareIndicator(text, compare({ items: [{ kind: 'row-only-yours', row: 'x', path: '' }] })).label,
      ...(['upgrade', 'align', 'revert', 'rebase'] as const).flatMap(action => [
        presetActionText(text, action),
        presetActionHint(text, action, conflicted, 'Template'),
        presetActionHint(text, action, status(), 'Template'),
        presetConfirmText(text, conflicted, action, 'Template'),
        presetResultText(text, { ok: true, changed: true, changes: action === 'upgrade' ? ['tool-fs'] : [], backupPath: '/x' }, action),
        presetResultText(text, { ok: true, changed: false, changes: [] }, action),
        presetResultText(text, { ok: false, changed: false, changes: [], reason: 'why' }, action),
      ]),
    ]
    for (const line of said) expect(line).toMatch(/^[^{}]+$/)
  })
})
