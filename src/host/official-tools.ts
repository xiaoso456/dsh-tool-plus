/**
 * The switches for DSH's own tools under 「预设」: what is off is taken from
 * the sessions that run on one of our presets.
 *
 * The presets themselves stay as DSH ships them. A switch kept there would
 * store a copy of the whole preset in the user's profile, and that copy would
 * have to be updated by hand after every DSH release.
 *
 * What a session offers is settled when its first turn starts. Taking a tool
 * away later would change the start of the prompt and cost the provider's
 * cache, so a changed switch reaches only sessions that have not started yet.
 * @module @xiaoso/dsh-tool-plus/host/official-tools
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-tools'
import type { ToolPlusSettings } from '../config/fields.ts'
import { toolsBehind } from '../config/official-tools.ts'
import { BUNDLED_PRESET_IDS } from '../rpc/presets.ts'

export type OfficialToolSettings = Pick<ToolPlusSettings, 'officialToolsOff'>

/**
 * Keep the switched-off tools away from every session on our presets.
 * @param settings - the current switches.
 * @returns to be called when the switches may have changed.
 */
export function installOfficialToolSwitches(ctx: Context, settings: () => OfficialToolSettings): () => void {
  /** Live sessions, each with what lifts its restriction. */
  const sessions = new Map<Agent, { started: boolean; lift?: () => unknown }>()

  const apply = (agent: Agent): void => {
    const session = sessions.get(agent) ?? { started: false }
    sessions.set(agent, session)
    void session.lift?.()
    session.lift = undefined
    const preset = (ctx.get('agentPresets') as AgentPresetRegistry | undefined)?.composedPreset(agent.ctx)
    const deny = preset !== undefined && BUNDLED_PRESET_IDS.includes(preset) ? toolsBehind(settings().officialToolsOff) : []
    if (deny.length > 0) session.lift = agent.ctx.tools.restrict({ deny })
  }

  ctx.on('agent/created', ({ agent }) => { apply(agent) })
  // A session can change its preset until its first turn.
  ctx.on('agent-preset/selected', (id) => {
    const agent = ctx.get('agents')?.get(id)
    if (agent !== undefined) apply(agent)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    const session = sessions.get(agent)
    if (session !== undefined && status === 'running') session.started = true
  })
  ctx.on('agent/disposed', ({ agent }) => { sessions.delete(agent) })
  ctx.effect(() => () => {
    for (const { lift } of sessions.values()) void lift?.()
    sessions.clear()
  }, 'tool-plus: official tool switches')

  return () => {
    for (const [agent, { started }] of sessions) if (!started) apply(agent)
  }
}
