/**
 * The presets as the settings page holds them: their state on the host, and
 * the switches the user moved but did not save. It lives at the page level, so
 * the save bar covers it and a tab change keeps it.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import {
  PRESET_ACTION_ENDPOINT,
  PRESET_STATUS_ENDPOINT,
  type PresetActionPayload,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetStatusListValue,
  type PresetStatusValue,
} from '../rpc/presets.ts'
import { presetSwitchable } from './preset-panel.ts'
import { readSession, writeSession } from './session-store.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'

/** Switches the user moved, by preset id. */
type Draft = Readonly<Record<string, boolean>>

export interface PresetsForm {
  /** The host has not answered yet. */
  loading: boolean
  /** Undefined while loading, and when the host gave no answer. */
  list: PresetStatusListValue | undefined
  /** Some switch stands differently from what is saved. */
  dirty: boolean
  /** Something is being written. */
  busy: boolean
  /** Where the switch of a preset stands, saved or not. */
  isOn: (preset: PresetStatusValue) => boolean
  toggle: (preset: PresetStatusValue, on: boolean) => void
  discard: () => void
  /** Write the moved switches. Those that failed stay moved and are returned with the reason. */
  save: () => Promise<{ preset: PresetStatusValue; reason: string | undefined }[]>
  /** Carry out one action right away. */
  run: (preset: PresetStatusValue, action: PresetActionValue) => Promise<PresetActionResultValue>
}

/** Ask the host; undefined when there is no channel or it refuses. */
async function fetchList(): Promise<PresetStatusListValue | undefined> {
  try {
    const result = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, PRESET_STATUS_ENDPOINT, {})
    return result.ok ? result.value as PresetStatusListValue : undefined
  } catch {
    return undefined
  }
}

async function apply(id: string, action: PresetActionValue): Promise<PresetActionResultValue> {
  try {
    const result = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, PRESET_ACTION_ENDPOINT, { id, action } satisfies PresetActionPayload)
    return result.ok ? result.value as PresetActionResultValue : { ok: false, changed: false, reason: result.error.message }
  } catch {
    return { ok: false, changed: false }
  }
}

function storedDraft(key: string): Draft {
  const stored = readSession(key)
  if (typeof stored !== 'object' || stored === null) return {}
  return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'))
}

/** @param draftKey - sessionStorage key the moved switches are kept under. */
export function usePresets(draftKey: string): PresetsForm {
  const [loading, setLoading] = useState(true)
  const [list, setList] = useState<PresetStatusListValue>()
  const [draft, setDraft] = useState<Draft>(() => storedDraft(draftKey))
  const [busy, setBusy] = useState(false)

  /** Take over an answer; without one, what is shown stays. */
  const show = useCallback((answer: PresetStatusListValue | undefined) => {
    if (answer !== undefined) setList(answer)
    setLoading(false)
  }, [])
  useEffect(() => { void fetchList().then(show) }, [show])
  useEffect(() => { writeSession(draftKey, Object.keys(draft).length === 0 ? null : draft) }, [draftKey, draft])

  // Judged against what is saved now: a preset may have changed or gone since the switch was moved.
  const moved = useMemo(
    () => (list?.presets ?? []).filter(preset => presetSwitchable(preset) && (draft[preset.id] ?? preset.on) !== preset.on),
    [list, draft],
  )

  /** Run some writes, then show what the host made of them. */
  const write = useCallback(async <T,>(work: () => Promise<T>, settle?: (outcome: T) => void): Promise<T> => {
    setBusy(true)
    const outcome = await work()
    const answer = await fetchList()
    // In one go: a switch must not jump back between the write and the answer.
    show(answer)
    settle?.(outcome)
    setBusy(false)
    return outcome
  }, [show])

  const save = useCallback(async () => {
    if (moved.length === 0) return []
    return write(async () => {
      const failed: { preset: PresetStatusValue; reason: string | undefined }[] = []
      // One after the other: every write takes the same profile file.
      for (const preset of moved) {
        const result = await apply(preset.id, preset.on ? 'release' : 'sync')
        if (!result.ok) failed.push({ preset, reason: result.reason })
      }
      return failed
    }, failed => setDraft(Object.fromEntries(failed.map(({ preset }) => [preset.id, !preset.on]))))
  }, [moved, write])

  return {
    loading,
    list,
    dirty: moved.length > 0,
    busy,
    isOn: preset => draft[preset.id] ?? preset.on,
    toggle: useCallback((preset: PresetStatusValue, on: boolean) => { setDraft(previous => ({ ...previous, [preset.id]: on })) }, []),
    discard: useCallback(() => { setDraft({}) }, []),
    save,
    run: useCallback((preset: PresetStatusValue, action: PresetActionValue) => write(() => apply(preset.id, action)), [write]),
  }
}
