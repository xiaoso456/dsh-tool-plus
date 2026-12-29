/** Which of DSH's own tools a session sees and the settings page lists, on the host's real tool registry. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it } from 'vitest'
import type { Config } from '../../src/config/settings.ts'
import { listOfficialTools } from '../../src/host/official-tool-list.ts'
import { mountPlugin, type PluginHost } from '../support/plugin-host.ts'

const OFFICIAL = [
  'schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view', 'plugin_manager',
  'web_search', 'web_fetch', 'create_goal', 'get_goal', 'update_goal', 'subagent',
]
const KEPT_BY_DEFAULT = ['web_search', 'web_fetch', 'create_goal', 'get_goal', 'update_goal', 'subagent']

const officialTool = (name: string) => defineTool({
  name, description: `About ${name}.`, parameters: {}, output: { schema: { type: 'string' }, render: ({ value }: { value: string }) => value }, execute: async () => name,
} as never)

const hosts: PluginHost[] = []
afterEach(async () => { for (const host of hosts.splice(0)) await host.dispose() })

/** The plugin on a host that offers the official tools and knows which preset each session runs on. */
async function deployment(config: Config = {}) {
  const host = await mountPlugin(config)
  hosts.push(host)
  const { ctx } = host
  const presets = new Map<unknown, string>()
  ctx.provide('agentPresets', { composedPreset: (agentCtx: unknown) => presets.get(agentCtx) } as never)
  for (const name of OFFICIAL) ctx.tools.register(officialTool(name))
  // Sessions get their contexts from a plugin that uses the tools, as in the host.
  let sessions!: Context
  await ctx.plugin({ inject: ['tools'], apply: (own: Context) => { sessions = own } } as never)
  let next = 0
  const open = async (preset?: string) => {
    const id = SessionId(`official-${++next}`)
    const agent = { id, session: { id, header: { version: 0, id, createdAt: 0 } }, status: 'idle' } as unknown as Agent
    const scope = createScope(sessions, agent)
    Object.assign(agent, { ctx: scope.ctx })
    if (preset !== undefined) presets.set(scope.ctx, preset)
    ctx.agents.enter(agent)
    await ctx.agents.announce(agent, 'startup' as never)
    return {
      tools: () => ctx.tools.getAll(agent).map(tool => tool.name).filter(name => OFFICIAL.includes(name)),
      start: () => { ctx.emit('agent/status', { agent, status: 'running' } as never) },
      choose: (chosen: string) => {
        presets.set(scope.ctx, chosen)
        ctx.emit('agent-preset/selected', id, chosen)
      },
    }
  }
  /** A save on the settings page, the way the Loader hands it to the plugin. */
  const save = (changes: Config) => {
    const live = host.plugin.effectiveConfig as Record<string, Record<symbol, (value: unknown) => void>>
    for (const [name, value] of Object.entries(changes)) live[name]![Symbol.for('cosmokit.volatile.write')]!(value)
    host.plugin.ctx.emit('loader/volatile-update', Object.keys(changes).map(name => [name]))
  }
  return { host, open, save }
}

it.each([
  ['our standard preset', 'tool-plus-standard', {}, KEPT_BY_DEFAULT],
  ['our PTC preset', 'tool-plus-ptc', {}, KEPT_BY_DEFAULT],
  ['everything on', 'tool-plus-ptc', { officialToolsOff: [] }, OFFICIAL],
  ['others off, one by its own name', 'tool-plus-ptc', { officialToolsOff: ['schedules', 'plugin_manager', 'goals', 'web_search', 'update_goal', 'gone'] }, ['web_fetch', 'subagent']],
  ['an official preset', 'standard', {}, OFFICIAL],
  ['a host without presets', undefined, {}, OFFICIAL],
] as const)('%s', async (_name, preset, config, seen) => {
  const { open } = await deployment(config)
  expect((await open(preset)).tools()).toEqual(seen)
})

it('a changed switch reaches sessions that have not started, and leaves the others as they are', async () => {
  const { open, save } = await deployment()
  const [fresh, started] = [await open('tool-plus-ptc'), await open('tool-plus-ptc')]
  started.start()
  save({ officialToolsOff: [] })
  expect(fresh.tools()).toEqual(OFFICIAL)
  expect(started.tools()).toEqual(KEPT_BY_DEFAULT)
  save({ officialToolsOff: ['plugin_manager', 'schedules'] })
  expect(fresh.tools()).toEqual(KEPT_BY_DEFAULT)
})

it('follows the session when another preset is chosen before its first turn', async () => {
  const { open } = await deployment()
  const session = await open('standard')
  session.choose('tool-plus-standard')
  expect(session.tools()).toEqual(KEPT_BY_DEFAULT)
  session.choose('standard')
  expect(session.tools()).toEqual(OFFICIAL)
})

it('gives everything back when the plugin goes away', async () => {
  const { host, open } = await deployment()
  const session = await open('tool-plus-ptc')
  await host.plugin.dispose()
  expect(session.tools()).toEqual(OFFICIAL)
})

/** A host whose presets bring these tools and load these modules. */
async function listed(presets: Record<string, { tools: string[]; modules?: Record<string, boolean | 'conditional'> }>) {
  const host = await mountPlugin({})
  hosts.push(host)
  const { ctx } = host
  let owner!: Context
  await ctx.plugin({ inject: ['tools'], apply: (own: Context) => { owner = own } } as never)
  ctx.tools.register(officialTool('mcp_everywhere'))
  let leases = 0
  const keys = new Map(Object.entries(presets).map(([id, { tools }]) => {
    const key = {}
    const scope = createScope(owner, key)
    for (const name of tools) scope.ctx.tools.register(officialTool(name))
    return [id, key]
  }))
  ctx.provide('agentPresets', {
    composedPreset: () => undefined,
    acquireScope: async (id: string) => {
      if (!keys.has(id)) throw new Error(`${id} cannot be mounted`)
      leases++
      return { key: keys.get(id), [Symbol.asyncDispose]: async () => { leases-- } }
    },
    compositionInventory: async () => Object.entries(presets).map(([id, { modules = {} }]) => ({
      id, isDefault: false, rows: Object.entries(modules).map(([moduleName, enabled]) => ({ entryId: null, moduleName, enabled })),
    })),
  } as never)
  const list = await listOfficialTools(host.plugin.ctx)
  expect(leases).toBe(0)
  return list
}

it('lists what our presets bring: known tools as one switch, new ones by their own name and description', async () => {
  const list = await listed({
    'tool-plus-ptc': { tools: ['schedule_create', 'schedule_list', 'brand_new', 'bash', 'read'] },
    'tool-plus-standard': { tools: ['schedule_create', 'cordis_inspect', 'brand_new'] },
    standard: { tools: ['only_elsewhere'] },
  })
  expect(list.map(({ id }) => id)).toEqual(['schedules', 'cordis_inspect', 'brand_new'])
  expect(list.at(-1)).toEqual({ id: 'brand_new', tools: ['brand_new'], description: 'About brand_new.' })
})

it('lists a known tool that reaches sessions only later, as long as its plugin is loaded', async () => {
  const list = await listed({
    'tool-plus-ptc': { tools: [], modules: { '@deepseek-ai/dsh-plan-mode': true, '@deepseek-ai/dsh-plugin-manager/tools': 'conditional', '@deepseek-ai/dsh-tool-goal': false } },
    standard: { tools: [], modules: { '@deepseek-ai/dsh-tool-skill': true } },
  })
  expect(list.map(({ id }) => id)).toEqual(['plugin_manager', 'exit_plan_mode'])
})

it('lists nothing on a host without presets', async () => {
  const host = await mountPlugin({})
  hosts.push(host)
  expect(await listOfficialTools(host.plugin.ctx)).toEqual([])
})
