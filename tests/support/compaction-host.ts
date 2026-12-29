/**
 * A conversation on the real DSH services: agent loop, session log, token meter,
 * `/compact` and spill store. Only the model is scripted. It reads the files it
 * is told to, one per step, and answers whatever a compaction asks it.
 */
import { Context, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import * as CommandCompact from '@deepseek-ai/dsh-command-compact'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { ToolResultPruner } from '@deepseek-ai/dsh-compaction-tool-result-pruner'
import LlmRuntime, {
  CONTEXT_WINDOW_EXCEEDED_CODE, createUserMessage, LlmAdapter, LlmError, ToolCallId,
  type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import LocalSpillStore from '@deepseek-ai/dsh-spill-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import * as ToolExecutor from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import ToolPlusCompaction from '../../src/compaction/dsh/engine.ts'
import ToolPlusResultPruner from '../../src/compaction/dsh/pruner.ts'
import { provideCompactionSettings } from '../../src/compaction/dsh/settings-service.ts'
import { resolveConfig } from '../../src/config/settings.ts'
import type { ToolPlusSettings } from '../../src/config/fields.ts'
import { registerRead } from '../../src/tools/read/adapter/index.ts'

/** What a request is for, told from its content alone. */
export type RequestKind = 'step' | 'handoff' | 'soft' | 'soft-prefix' | 'official'

export interface RecordedRequest {
  kind: RequestKind
  model: string
  /** Every message as `role: text`, tool calls included. */
  text: string
  options: GenerateOptions
}

/** How the scripted model behaves. Tests change it between turns. */
export interface ModelScript {
  /** Paths or whole arguments to read, one per step; then the turn ends. */
  reads: (string | Record<string, unknown>)[]
  /**
   * Refuse a request of this kind, once per entry. `too-long` is what a provider
   * says about its window; `dropped` loses the connection in the middle of the answer.
   */
  refuse: { kind: RequestKind; how: 'error' | 'too-long' | 'dropped' }[]
  /** Refuse any compaction request with more characters than this. */
  longest: number
  /** Awaited before a compaction request is answered. */
  hold: Promise<void> | undefined
  /** Overrides the answer to a compaction request. */
  answer: (kind: RequestKind, count: number) => string
}

export interface CompactionHostOptions {
  settings?: Partial<ToolPlusSettings>
  /** Mount the official rows instead of ours. */
  official?: boolean
  window?: number
  /** The most the models can write in one answer. */
  maxOutput?: number
  /** Output of the `read` tool for a path, or `disk` for this plugin's own tool. */
  files?: ((path: string) => string) | 'disk'
}

const PROVIDER = 'scripted'

const textOf = (content: readonly unknown[]): string => content.map((block) => {
  const { text, name, arguments: args } = block as { text?: string; name?: string; arguments?: unknown }
  return text ?? (name === undefined ? '' : `${name}(${typeof args === 'string' ? args : JSON.stringify(args)})`)
}).join('')

function kindOf({ purpose, messages, system }: GenerateOptions): RequestKind {
  if (purpose !== 'compaction') return 'step'
  // A turn the cut goes through is summarized in a request of its own.
  if (system !== undefined) return textOf(messages.at(-1)!.content).includes('MUST summarize prefix') ? 'soft-prefix' : 'soft'
  return textOf(messages.at(-1)!.content).includes('CONTEXT CHECKPOINT COMPACTION') ? 'official' : 'handoff'
}

export async function mountCompaction({ settings = {}, official = false, window = 40_000, maxOutput = 2_000, files = path => `content of ${path}` }: CompactionHostOptions = {}) {
  const ctx = new Context()
  const fibers: Fiber[] = []
  const mount = async (plugin: unknown, config: unknown = {}): Promise<void> => { fibers.push(await ctx.plugin(plugin as never, config as never)) }
  const spillRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-plus-compaction-'))
  const requests: RecordedRequest[] = []
  const script: ModelScript = {
    reads: [], refuse: [], longest: Infinity, hold: undefined,
    answer: (kind, count) => `${kind === 'handoff' ? '## Goal\n' : ''}${kind} summary ${count}`,
  }
  let current = { ...settings }

  class ScriptedModel extends LlmAdapter {
    override async listModels() { return [{ provider: PROVIDER, id: 'main', name: 'Main' }, { provider: PROVIDER, id: 'writer', name: 'Writer' }, { provider: PROVIDER, id: 'small', name: 'Small' }] }
    override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
      return { provider, id: model, name: model, context: { contextWindow: model === 'small' ? window / 2 : window }, defaultMaxTokens: maxOutput }
    }
    override async* stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      const kind = kindOf(options)
      const text = [...options.system === undefined ? [] : [`system: ${options.system}`], ...options.messages.map(message => `${message.role}: ${textOf(message.content)}`)].join('\n')
      requests.push({ kind, model: options.model, text, options })
      if (kind !== 'step') await script.hold
      options.signal?.throwIfAborted()
      const at = script.refuse.findIndex(entry => entry.kind === kind)
      const refusal = at === -1 ? undefined : script.refuse.splice(at, 1)[0]!.how
      if (refusal === 'too-long' || (kind !== 'step' && text.length > script.longest)) throw new LlmError('prompt is too long', CONTEXT_WINDOW_EXCEEDED_CODE)
      if (refusal === 'error') throw new LlmError('scripted refusal', 'HTTP_400')
      if (refusal === 'dropped') {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'only the start of ' }
        yield { type: 'finish', reason: { kind: 'error', failure: { message: 'connection lost mid-reply', code: 'TRANSPORT' } } } as never
        return
      }
      const read = kind === 'step' ? script.reads.shift() : undefined
      if (read === undefined) {
        const answer = kind === 'step' ? 'done' : script.answer(kind, requests.filter(request => request.kind === kind).length)
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: answer }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
        yield { type: 'finish', reason: { kind: 'stop' } } as never
        return
      }
      const call = { type: 'tool-call' as const, id: ToolCallId(`call-${requests.length}`), name: 'read', arguments: JSON.stringify(typeof read === 'string' ? { path: read } : read) }
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: call.id, name: call.name, argumentsDelta: call.arguments }
      yield { type: 'block-end', index: 0, block: call }
      yield { type: 'finish', reason: { kind: 'tool-calls' } } as never
    }
  }

  for (const service of [
    SessionDataPersisted, SystemPrompt, ToolRuntime, ToolExecutor, SessionProjection,
    AgentRegistry, SessionStore, LlmRuntime, TokenMeter, CommandRuntime, AgentLoop,
  ]) await mount(service)
  await mount(LocalSpillStore, { root: spillRoot, cleanupPeriodDays: 0 })
  ctx.llm.registerAdapter([PROVIDER], new ScriptedModel())
  if (files === 'disk') registerRead(ctx, () => resolveConfig(current))
  else ctx.tools.register(defineTool({
    name: 'read',
    description: 'Read a file',
    parameters: { path: { type: 'string', required: true, description: 'File to read' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args: unknown, value: { text: string }) => [{ type: 'text' as const, text: value.text }],
    },
    execute: async ({ path }: { path: string }) => ({ text: files(path) }),
  } as never))
  provideCompactionSettings(ctx, () => resolveConfig(current).compaction)
  await mount(official ? ToolResultPruner : ToolPlusResultPruner, { thresholdChars: 8_192, headChars: 4_096, tailChars: 1_024 })
  await mount(official ? BasicCompactionEngine : ToolPlusCompaction, { headroomTokens: 4_000, maxTokens: 2_000 })
  await mount(CommandCompact)

  let sessions = 0
  const conversation = async (seed?: readonly SessionEvent[]) => {
    const sessionId = SessionId(`compaction-${sessions += 1}`)
    const agentOptions = { provider: PROVIDER, model: 'main' }
    const { agent } = seed === undefined
      ? await ctx.agents.create({ sessionId, agentOptions })
      : await ctx.agents.createFromData(await ctx.sessionData.create(sessionId, {}, { seed }), { agentOptions })
    return {
      agent,
      say: async (text: string, reads: ModelScript['reads'] = []) => {
        script.reads = [...reads]
        agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
        await agent.whenIdle()
      },
      switchTo: (model: string) => { agent.model.select({ provider: PROVIDER, model }) },
      compact: async () => (await ctx.commands.execute(agent, '/compact', [], new AbortController().signal))!.result,
      log: () => logOf(agent),
      /** What the next request would show the model. */
      visible: () => agent.session.deriveMessages().map(message => `${message.role}: ${textOf(message.content)}`),
    }
  }

  return {
    ctx, requests, script, conversation,
    kinds: () => requests.map(request => request.kind),
    set: (change: Partial<ToolPlusSettings>) => { current = { ...current, ...change } },
    dispose: async () => {
      for (const fiber of fibers.splice(0).reverse()) await fiber.dispose()
      fs.rmSync(spillRoot, { recursive: true, force: true })
    },
  }
}

export function logOf({ session }: Agent): SessionEvent[] {
  return Array.from({ length: session.seq }, (_, seq) => session.eventAt(seq as never)!)
}
