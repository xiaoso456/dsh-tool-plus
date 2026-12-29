/**
 * DSH's own tools in our presets, as the settings page holds them. It lives at
 * the page level, so a tab change does not ask the host again.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useEffect, useState } from 'react'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { OFFICIAL_TOOLS_ENDPOINT, type OfficialToolsValue } from '../rpc/official-tools.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'

/** @returns undefined until the host answers, and when it does not. */
export function useOfficialTools(): readonly OfficialToolsValue[] | undefined {
  const [list, setList] = useState<readonly OfficialToolsValue[]>()
  useEffect(() => {
    createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, OFFICIAL_TOOLS_ENDPOINT, {}).then(
      (answer) => { if (answer.ok) setList(answer.value as readonly OfficialToolsValue[]) },
      () => { /* No RPC channel (CLI-only deployment): there is nothing to list. */ },
    )
  }, [])
  return list
}
