/**
 * Wire contract of the endpoint behind 「官方工具」.
 * @module @xiaoso/dsh-tool-plus/rpc/official-tools
 */

/** Endpoint that lists DSH's own tools in our presets, as the running host has them. */
export const OFFICIAL_TOOLS_ENDPOINT = 'official-tools/list'

/** One switch: a tool, or several that belong together. */
export interface OfficialToolsValue {
  /** What the setting `officialToolsOff` stores for it. */
  id: string
  tools: readonly string[]
  /** What the tool says about itself, for one this plugin has no text for. */
  description?: string
}
