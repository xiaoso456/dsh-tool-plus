/**
 * The state of the native packages as the settings page holds it. It lives at
 * the page level, so coming back to the tab shows the last answer at once
 * instead of filling it in a moment later.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useMemo, useState } from 'react'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { NATIVE_STATUS_ENDPOINT, type NativeComponentsValue } from '../rpc/runtime-status.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'

export interface NativeStatus {
  /** The last answer; undefined before the first, and when there is no channel to ask over. */
  result: NativeComponentsValue | 'failed' | undefined
  check: () => Promise<NativeComponentsValue | 'failed'>
}

export function useNativeStatus(): NativeStatus {
  const [result, setResult] = useState<NativeStatus['result']>()
  const check = useCallback(async () => {
    try {
      const answer = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, NATIVE_STATUS_ENDPOINT, {})
      const checked = answer.ok ? answer.value as NativeComponentsValue : 'failed'
      setResult(checked)
      return checked
    } catch {
      // No RPC channel (CLI-only deployment): the page says nothing rather than guess.
      return 'failed'
    }
  }, [])
  return useMemo(() => ({ result, check }), [result, check])
}
