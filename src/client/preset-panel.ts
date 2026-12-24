/**
 * What the preset groups say and offer for each state the host can report.
 * No React, no DOM, no I/O: `PresetPanel.tsx` only draws the result.
 * @module @xiaoso/dsh-tool-plus/client/preset-panel
 */

import type { OfficialPartValue, PresetActionResultValue, PresetChangeValue, PresetStatusValue } from '../rpc/presets.ts'
import type { BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

/** Fill `{name}` placeholders; the values may hold any character. */
function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
}

/** The presets DSH ships carry no name of their own; its client translates them by id, and so do we. */
const SHIPPED_NAME_KEYS: Readonly<Record<string, BashPlusLocaleKey>> = {
  standard: 'presetNameStandard',
  ptc: 'presetNamePtc',
  minimal: 'presetNameMinimal',
  cordis: 'presetNameCreator',
}

export function presetName(t: Translate, { id, name }: Pick<PresetStatusValue, 'id' | 'name'>): string {
  const key = Object.hasOwn(SHIPPED_NAME_KEYS, id) ? SHIPPED_NAME_KEYS[id] : undefined
  return name || (key === undefined ? id : t(key))
}

const PART_KEYS: Readonly<Record<OfficialPartValue, BashPlusLocaleKey>> = {
  'tool-bash': 'presetPartShell',
  'tool-pwsh': 'presetPartPwsh',
  'tool-fs': 'presetPartFiles',
  'tool-fs-search': 'presetPartSearch',
  compaction: 'presetPartCompaction',
}

/** One row: what is said about a preset, and the one thing that may need doing. */
export interface PresetView {
  /** Absent when there is nothing worth saying, e.g. because the switch says it. */
  status?: string
  /** Color of the dot before the status; a plain remark has none. */
  tone?: 'ok' | 'info' | 'warn' | 'error'
  /** The longer explanation behind an info icon. */
  detail?: string
  action?: 'sync' | 'update'
}

/** The action that sets a preset right. Repairing comes first: it keeps what the user changed. */
function neededAction({ builtIn, on, official, outdated }: PresetStatusValue): PresetView['action'] {
  // All there is to do with one of DSH's own is to switch it off.
  if (builtIn) return undefined
  if (on && official.length > 0) return 'sync'
  return outdated ? 'update' : undefined
}

export function presetView(t: Translate, preset: PresetStatusValue): PresetView {
  const action = neededAction(preset)
  switch (preset.health) {
    case 'missing': return { tone: 'error', status: t('presetMissing'), detail: t('presetMissingDetail') }
    case 'broken': return { tone: 'error', status: t('presetBroken'), detail: preset.reason, action }
    case 'unreadable': return { tone: 'error', status: t('presetUnreadable'), action }
    case 'ok':
  }
  if (action === 'sync') {
    const parts = preset.official.map(part => t(PART_KEYS[part])).join(t('presetListSeparator'))
    return { tone: 'warn', status: fill(t('presetPartlyOfficial'), { parts }), action }
  }
  if (action === 'update') {
    // An edited preset differs because of the user, an update, or both; it is not known which.
    if (preset.edited) return { tone: 'info', status: t('presetDiffers'), action }
    return { tone: 'warn', status: t(preset.own ? 'presetOfficialUpdated' : 'presetOriginalUpdated'), action }
  }
  if (preset.own) return { tone: 'ok', status: t('presetOk') }
  if (preset.builtIn) return { tone: 'info', status: t('presetBuiltIn') }
  return preset.userMade ? { status: t('presetUserMade') } : {}
}

/** Whether carrying out the action may lose something the user wrote. */
export function presetNeedsConfirm(preset: PresetStatusValue, action: PresetView['action']): boolean {
  return action === 'update' && preset.edited
}

/** Whether the preset can be switched between our tools and the official ones. */
export function presetSwitchable({ own, health }: PresetStatusValue): boolean {
  return !own && (health === 'ok' || health === 'broken')
}

/** The user should see this preset without having to look for it. */
export function presetNeedsAttention(t: Translate, preset: PresetStatusValue): boolean {
  const { tone } = presetView(t, preset)
  return tone === 'warn' || tone === 'error'
}

/** The line that reports the outcome of an action. */
export function presetResultText(t: Translate, preset: PresetStatusValue, action: 'sync' | 'update', result: PresetActionResultValue): string {
  const name = presetName(t, preset)
  if (!result.ok) return presetFailureText(t, preset, result.reason)
  if (action === 'sync') return fill(t('presetRepaired'), { name })
  return result.backupPath === undefined
    ? fill(t('presetUpdated'), { name })
    : fill(t('presetUpdatedBackup'), { name, file: result.backupPath.replace(/^.*[\\/]/, '') })
}

export function presetFailureText(t: Translate, preset: PresetStatusValue, reason: string | undefined): string {
  return fill(t('presetFailed'), { name: presetName(t, preset), reason: reason ?? t('presetUnavailable') })
}

export function presetUpdateTitle(t: Translate, preset: PresetStatusValue): string {
  return fill(t('presetDiffTitle'), { name: presetName(t, preset) })
}

export function presetSwitchLabel(t: Translate, preset: PresetStatusValue): string {
  return fill(t('presetSwitchLabel'), { name: presetName(t, preset) })
}

/** One line of the comparison: the place, its value today and after the update. */
export interface PresetDiffRow {
  item: string
  now: string
  next: string
}

export function presetDiffRow(t: Translate, { kind, row, path, now, next }: PresetChangeValue): PresetDiffRow {
  return {
    item: path === '' ? row : `${row}.${path}`,
    now: now ?? t(kind === 'added' ? 'presetDiffAbsent' : 'presetDiffPresent'),
    next: next ?? t(kind === 'removed' ? 'presetDiffRemoved' : 'presetDiffAdded'),
  }
}

/**
 * What the 压缩 settings do not reach although the preset runs on our tools:
 * `fixable` ones still mount the official modules, for the others there is no
 * matching pair to replace.
 */
export function presetsWithoutOurCompaction(presets: readonly PresetStatusValue[]): { fixable: PresetStatusValue[]; other: PresetStatusValue[] } {
  const missed = presets.filter(({ builtIn, on, health, ourCompaction }) => !builtIn && on && health === 'ok' && !ourCompaction)
  const fixable = missed.filter(({ official }) => official.includes('compaction'))
  return { fixable, other: missed.filter(preset => !fixable.includes(preset)) }
}

/** Put the names of some presets into a sentence. */
export function presetNames(t: Translate, sentence: BashPlusLocaleKey, presets: readonly PresetStatusValue[]): string {
  return fill(t(sentence), { presets: presets.map(preset => presetName(t, preset)).join(t('presetListSeparator')) })
}
