/**
 * Preset endpoints for the settings page's 「全局」tab: the list and one action
 * on one preset. This is the wire half only; reading and writing the profile
 * lives in `host/preset-host.ts`, deciding in `src/presets/**`.
 * @module @xiaoso/dsh-tool-plus/host/rpc/presets
 */

import {
  PRESET_ACTION_ENDPOINT,
  PRESET_STATUS_ENDPOINT,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetStatusListValue,
} from '../../rpc/presets.ts'
import { asRecord, RpcBadRequest, type RpcEndpoints } from './endpoints.ts'

/** What the endpoints need done on the host. */
export interface PresetHost {
  list(): Promise<PresetStatusListValue>
  /** Apply one action to one preset. The only path that writes. */
  apply(id: string, action: PresetActionValue): Promise<PresetActionResultValue>
}

const ACTIONS: readonly unknown[] = ['sync', 'release', 'update'] satisfies PresetActionValue[]

export function presetEndpoints(host: PresetHost): RpcEndpoints {
  return {
    [PRESET_STATUS_ENDPOINT]: () => host.list(),
    // A half-formed request must never reach the write path, so it is checked here.
    [PRESET_ACTION_ENDPOINT]: (payload) => {
      const { id, action } = asRecord(payload) ?? {}
      if (typeof id !== 'string' || id.length === 0) throw new RpcBadRequest('id must be a non-empty string')
      if (!ACTIONS.includes(action)) throw new RpcBadRequest(`action must be one of ${ACTIONS.join(', ')}`)
      return host.apply(id, action as PresetActionValue)
    },
  }
}
