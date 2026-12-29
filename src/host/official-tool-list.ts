/**
 * Which of DSH's own tools our presets bring, read from the running host, so a
 * tool that a DSH release adds or drops needs no change here.
 *
 * Only what the presets themselves bring counts. Tools of the whole deployment
 * (MCP servers, other plugins) are switched where they were added, and a tool a
 * session gets for itself (`cua_run_code`) cannot be taken away from it.
 * @module @xiaoso/dsh-tool-plus/host/official-tool-list
 */

import type { Context } from '@deepseek-ai/cordis'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { createScope, type ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { KNOWN_OFFICIAL_TOOLS } from '../config/official-tools.ts'
import type { OfficialToolsValue } from '../rpc/official-tools.ts'
import { BUNDLED_PRESET_IDS } from '../rpc/presets.ts'
import { CARD_TOOL_KEYS } from '../web/contract.ts'

/** Longest description sent to the page, which shows one line and the rest on hover. */
const DESCRIPTION_MAX_CHARS = 300

/**
 * What presets have registered, whatever their sessions show the model: a PTC
 * session lists only `run_code`. The host hands every registration to the root
 * of a scope, so a scope that no session uses gets a root that is only read.
 */
async function registeredIn(ctx: Context, presets: readonly ScopeKey[]): Promise<ToolDefinition[]> {
  const scope = createScope(ctx, {})
  try {
    const root = new NativeToolRegistry()
    scope.ctx.tools.setRoot(root)
    const everywhere = new Set(root.getAll())
    return presets.flatMap(preset => root.getAll(preset).filter(tool => !everywhere.has(tool)))
  } finally {
    await scope.dispose()
  }
}

/** The modules our presets load; a row whose condition is still open counts. */
async function modulesOf(registry: AgentPresetRegistry): Promise<Set<string>> {
  const compositions = await registry.compositionInventory()
  return new Set(compositions
    .filter(({ id }) => BUNDLED_PRESET_IDS.includes(id))
    .flatMap(({ rows }) => rows.filter(row => row.enabled !== false).map(row => row.moduleName)))
}

/** One switch for each group we know, then one for each other tool. */
function switchesFor(tools: ReadonlyMap<string, ToolDefinition>, modules: ReadonlySet<string>): OfficialToolsValue[] {
  const known = KNOWN_OFFICIAL_TOOLS.filter(group => modules.has(group.module) || group.tools.some(name => tools.has(name)))
  const covered = new Set<string>([...CARD_TOOL_KEYS, ...KNOWN_OFFICIAL_TOOLS.flatMap(group => group.tools)])
  return [
    ...known.map(({ id, tools: names }) => ({ id, tools: names })),
    ...[...tools.values()].filter(({ name }) => !covered.has(name)).map(({ name, description }) => ({
      id: name, tools: [name], description: description.trim().slice(0, DESCRIPTION_MAX_CHARS),
    })),
  ]
}

/** @returns nothing on a host without presets; a preset that cannot be mounted is left out. */
export async function listOfficialTools(ctx: Context): Promise<OfficialToolsValue[]> {
  const registry = ctx.get('agentPresets') as AgentPresetRegistry | undefined
  if (registry === undefined) return []
  const leases = (await Promise.allSettled(BUNDLED_PRESET_IDS.map(id => registry.acquireScope(id))))
    .flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  try {
    const tools = await registeredIn(ctx, leases.map(({ key }) => key))
    return switchesFor(new Map(tools.map(tool => [tool.name, tool])), await modulesOf(registry))
  } finally {
    await Promise.all(leases.map(lease => lease[Symbol.asyncDispose]()))
  }
}
