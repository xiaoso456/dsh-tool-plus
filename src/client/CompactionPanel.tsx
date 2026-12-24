/**
 * The two parts of the 压缩 tab that need the host: the model list behind the
 * summary-model row, and a note for presets this feature does not reach.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { SUMMARY_MODELS_ENDPOINT, type SummaryModelsValue } from '../rpc/compaction.ts'
import { PRESET_STATUS_ENDPOINT, type PresetStatusListValue } from '../rpc/presets.ts'
import type { BashPlusLocaleKey } from './locales.ts'
import { presetLabel } from './preset-panel.ts'
import { SelectRow, type SelectItem } from './rows.tsx'
import { createWebConnectionRpc } from './web-connection-rpc.ts'

/** One read-only answer of the host; undefined until it arrives, and when there is no channel to ask on. */
function useHostValue<T>(endpoint: string): T | undefined {
  const [value, setValue] = useState<T>()
  useEffect(() => {
    let mounted = true
    void (async () => {
      try {
        const result = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, endpoint, {})
        if (mounted && result.ok) setValue(result.value as T)
      } catch {
        // No RPC channel in this deployment: the row still works with what is stored.
      }
    })()
    return () => { mounted = false }
  }, [endpoint])
  return value
}

/** Selector for `model` fields: the session's own model, then every model the host offers, by provider. */
export function ModelRow(props: Omit<Parameters<typeof SelectRow>[0], 'items'>): ReactNode {
  const { t, control } = props
  const offered = useHostValue<SummaryModelsValue>(SUMMARY_MODELS_ENDPOINT)
  const items = useMemo((): readonly SelectItem[] => {
    const listed = (offered?.providers ?? []).flatMap(({ name, models }): SelectItem[] => [
      { heading: name },
      ...models.map(model => ({ value: model.value, label: model.name })),
    ])
    const known = control.value === '' || listed.some(item => 'value' in item && item.value === control.value)
    return [
      { value: '', label: t('optSessionModel') },
      // A stored model that is no longer offered stays visible, so the user can see what to change.
      ...known ? [] : [{ value: control.value, label: control.value }],
      ...listed,
    ]
  }, [offered, control.value, t])
  return <SelectRow {...props} items={items} />
}

/**
 * Names the presets of ours that still run the official compaction. That happens
 * when the user's profile overrides a preset: the override replaces our rows,
 * and the switch above would do nothing without a word.
 */
export function CompactionPresetNote(props: { t: (key: BashPlusLocaleKey) => string }): ReactNode {
  const status = useHostValue<PresetStatusListValue>(PRESET_STATUS_ENDPOINT)
  const missed = (status?.presets ?? []).filter(preset => preset.source === 'ours' && !preset.ourCompaction)
  if (missed.length === 0) return null
  return (
    <p className="tps-readOnly" role="status" data-testid="compaction-presets-missed">
      {props.t('compactionPresetsMissed').replace('{presets}', () => missed.map(presetLabel).join(props.t('presetListSeparator')))}
    </p>
  )
}
