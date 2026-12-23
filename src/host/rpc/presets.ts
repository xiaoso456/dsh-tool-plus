/**
 * Preset endpoints for the settings page's 「全局」tab: the roster, one action
 * on one preset, and a read-only comparison. This is the wire half only; reading
 * and writing the profile lives in `host/preset-host.ts`, deciding in
 * `src/presets/**`.
 * @module @xiaoso/dsh-tool-plus/host/rpc/presets
 */

import {
  PRESET_ACTION_ENDPOINT,
  PRESET_COMPARE_ENDPOINT,
  PRESET_STATUS_ENDPOINT,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetCompareValue,
  type PresetStatusListValue,
} from '../../rpc/presets.ts'
import { asRecord, RpcBadRequest, type RpcEndpoints } from './endpoints.ts'

/** What the endpoints need done on the host. */
export interface PresetHost {
  /** Every declared preset with its conflicts and template diff. */
  list(): Promise<PresetStatusListValue>
  /** Apply one action to one preset. The only path that writes. */
  apply(id: string, action: PresetActionValue, templateId?: string): Promise<PresetActionResultValue>
  /** Compare one preset with one of our declarations. */
  compare(presetId: string, templateId: string): Promise<PresetCompareValue>
}

const ACTIONS: readonly unknown[] = ['upgrade', 'align', 'revert', 'rebase'] satisfies PresetActionValue[]

/** A half-formed request must never reach the write path, so ids are checked here. */
function id(record: Record<string, unknown> | undefined, field: string): string {
  const value = record?.[field]
  if (typeof value !== 'string' || value.length === 0) throw new RpcBadRequest(`${field} must be a non-empty string`)
  return value
}

export function presetEndpoints(host: PresetHost): RpcEndpoints {
  return {
    [PRESET_STATUS_ENDPOINT]: () => host.list(),
    [PRESET_COMPARE_ENDPOINT]: (payload) => {
      const request = asRecord(payload)
      return host.compare(id(request, 'presetId'), id(request, 'templateId'))
    },
    [PRESET_ACTION_ENDPOINT]: (payload) => {
      const request = asRecord(payload)
      const action = request?.action
      if (!ACTIONS.includes(action)) throw new RpcBadRequest(`action must be one of ${ACTIONS.join(', ')}`)
      return host.apply(
        id(request, 'id'),
        action as PresetActionValue,
        request?.templateId === undefined ? undefined : id(request, 'templateId'),
      )
    },
  }
}
