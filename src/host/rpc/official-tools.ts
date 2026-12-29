/**
 * Endpoint of 「官方工具」 on the settings page. The wire half only; reading
 * the host is `host/official-tool-list.ts`.
 * @module @xiaoso/dsh-tool-plus/host/rpc/official-tools
 */

import { OFFICIAL_TOOLS_ENDPOINT, type OfficialToolsValue } from '../../rpc/official-tools.ts'
import type { RpcEndpoints } from './endpoints.ts'

export function officialToolEndpoints(list: () => Promise<readonly OfficialToolsValue[]>): RpcEndpoints {
  return { [OFFICIAL_TOOLS_ENDPOINT]: list }
}
