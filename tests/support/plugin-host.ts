/**
 * The plugin mounted on the real DSH services it depends on, driven the way a
 * model step drives it. Mounting takes most of a second, so a spec shares one
 * host per configuration and separates its tests by conversation instead.
 */
import { Context, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterAll } from 'vitest'
import type { Config } from '../../src/config/settings.ts'
import * as ToolPlus from '../../src/index.ts'

const signal = new AbortController().signal
let nextId = 0

export interface CallResult {
  text: string
  isError: boolean
}

/** One agent session: its own persistent shell and working directory. */
export interface Conversation {
  agent: Agent
  call: (tool: string, args: Record<string, unknown>) => Promise<CallResult>
  /** Several calls of one model step; the host decides which of them may overlap. */
  callTogether: (...calls: Array<[tool: string, args: Record<string, unknown>]>) => Promise<CallResult[]>
  bash: (command: string, args?: Record<string, unknown>) => Promise<CallResult>
  /** Wait for a background job and return everything it wrote for the model. */
  jobOutput: (started: CallResult) => Promise<string>
}

export interface PluginHost {
  ctx: Context
  /** This plugin's fiber: disposing it is what a host reload does. */
  plugin: Fiber
  /** The `shellEnv` provider's fiber, so a test can take that service away. */
  shellEnv: Fiber
  conversation: (cwd?: string) => Conversation
  dispose: () => Promise<void>
}

export async function mountPlugin(config: Config = {}): Promise<PluginHost> {
  const ctx = new Context()
  const fibers: Fiber[] = []
  const mount = async (...plugin: Parameters<Context['plugin']>): Promise<Fiber> => {
    const fiber = await ctx.plugin(...plugin)
    fibers.push(fiber)
    return fiber
  }
  for (const service of [
    SessionDataPersisted, SystemPrompt, ToolRuntime, ToolExecutor, SessionProjection,
    AgentRegistry, SessionStore, LocalJobRegistry, ToolJobs,
  ]) await mount(service as never)
  const shellEnv = await mount(ShellEnv as never)
  const plugin = await mount(ToolPlus as never, config as never)

  const conversation = (cwd?: string): Conversation => {
    const scope = ctx.plugin(() => {})
    fibers.push(scope)
    const id = SessionId(`spec-${++nextId}`)
    const header = { version: 0, id, createdAt: 0, ...cwd !== undefined ? { cwd } : {} }
    const agent = { id, ctx: scope.ctx, inject: () => {}, session: { id, header } } as unknown as Agent
    ctx.agents.register(agent)

    const callTogether: Conversation['callTogether'] = async (...calls) => {
      const batch = await ctx.tools.execute({
        signal,
        calls: calls.map(([tool, args]) => ({ type: 'tool-call', id: ToolCallId(`call-${++nextId}`), name: tool, arguments: JSON.stringify(args) })),
        agent,
      })
      return batch.results.map(({ result: { content, isError } }) =>
        ({ text: content.map(block => block.type === 'text' ? block.text : '').join(''), isError: isError === true }))
    }
    const call: Conversation['call'] = async (tool, args) => (await callTogether([tool, args]))[0]!

    return {
      agent,
      call,
      callTogether,
      bash: (command, args = {}) => call('bash', { command, ...args }),
      jobOutput: async (started) => {
        const job = started.text.match(/backgrounded as job (bash-[0-9a-z]+)/)?.[1] as JobId | undefined
        if (job === undefined) throw new Error(`no job id in: ${started.text}`)
        await ctx.jobs.wait(job, 20_000, agent.id)
        return ctx.jobs.readAt(job, 0, agent.id).chunks
          .filter(chunk => chunk.channel !== 'log').map(chunk => chunk.text).join('')
      },
    }
  }

  return {
    ctx,
    plugin,
    shellEnv,
    conversation,
    dispose: async () => {
      for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
    },
  }
}

const shared = new Map<string, Promise<PluginHost>>()

/** The spec's shared host for `config`, mounted on first use and disposed at the end. */
export function pluginHost(config: Config = {}): Promise<PluginHost> {
  const key = JSON.stringify(config)
  let host = shared.get(key)
  if (host === undefined) shared.set(key, host = mountPlugin(config))
  return host
}

afterAll(async () => {
  for (const host of shared.values()) await (await host).dispose()
  shared.clear()
})
