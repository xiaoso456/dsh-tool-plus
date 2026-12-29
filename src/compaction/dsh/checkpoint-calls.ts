/**
 * The model calls behind one checkpoint, through `ctx.llm`. The log records what
 * a checkpoint cost, so this remembers them.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/checkpoint-calls
 */

import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, CONTEXT_WINDOW_EXCEEDED_CODE, createUserMessage, LlmError, RETRY_CODE_CHOICES } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, GenerateOptions, LlmResolvedModelInfo, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { withRetry } from '../core/retry.ts'
import { PromptTooLong, type LiveConversation, type SummaryModel } from '../core/summary-model.ts'
import type { Checkpoint, ModelRoute } from './types.ts'

interface ModelCall extends ModelRoute {
  readonly maxTokens?: number
  readonly output: ContentBlock[]
  readonly usage?: TokenUsage
}

type ModelRequest = Omit<GenerateOptions, 'sessionId' | 'purpose' | 'signal'>

/**
 * What the host counts as worth sending again. A request that ran out of time
 * is not: upstream goes on to the next model instead of waiting as long again.
 */
const MAY_PASS: ReadonlySet<string> = new Set(RETRY_CODE_CHOICES.filter(code => code !== 'TIMEOUT'))

function sumUsage(calls: readonly ModelCall[]): TokenUsage | undefined {
  const all = calls.flatMap(({ usage }) => usage === undefined ? [] : [usage])
  if (all.length === 0) return undefined
  const sum = (field: 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'): number =>
    all.reduce((total, usage) => total + (usage[field] ?? 0), 0)
  return {
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheReadTokens: sum('cacheReadTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
  }
}

/** Without a limit the field stays out of the request, and the provider's own applies. */
function limit(maxTokens: number | undefined): Pick<GenerateOptions, 'maxTokens'> {
  return maxTokens === undefined ? {} : { maxTokens }
}

function failureOf(error: unknown): unknown {
  return error instanceof LlmError && error.failure.code === CONTEXT_WINDOW_EXCEEDED_CODE
    ? new PromptTooLong(error.message, { cause: error })
    : error
}

export class CheckpointCalls {
  private readonly calls: ModelCall[] = []

  /** @param retries - how often one request is sent again after a failure that may pass. */
  constructor(private readonly ctx: Context, private readonly session: Session, private readonly retries: number) {}

  /** A model to ask outside the conversation. */
  async model(route: ModelRoute, signal: AbortSignal): Promise<SummaryModel> {
    const info = await this.ctx.llm.resolveModelInfo(route.provider, route.model, signal)
    return {
      contextWindow: info.context?.contextWindow,
      maxOutputTokens: info.defaultMaxTokens,
      ask: (system, question, maxTokens, abort) => this.call({
        ...route, ...this.effort(info), ...limit(maxTokens), system,
        messages: [createUserMessage({ content: [{ type: 'text', text: question }], source: { kind: 'user' } })],
      }, abort),
    }
  }

  /**
   * The conversation as the model `route` would continue it.
   * @param messages - what the next request would send, system prompt first.
   */
  async conversation(route: ModelRoute, messages: GenerateOptions['messages'], promptTokens: number, signal: AbortSignal): Promise<LiveConversation> {
    const tools = this.session.requestHeader()?.tools
    const toolHistory = this.session.toolHistory()
    const info = await this.ctx.llm.resolveModelInfo(route.provider, route.model, signal)
    return {
      contextWindow: info.context?.contextWindow,
      maxOutputTokens: info.defaultMaxTokens,
      promptTokens,
      continueWith: (instruction, maxTokens, abort) => this.call({
        ...route, ...this.effort(info), ...limit(maxTokens), toolHistory,
        messages: [...messages, { role: 'user', content: [{ type: 'text', text: instruction }] }],
        ...tools === undefined ? {} : { tools: [...tools] },
      }, abort),
    }
  }

  /** The session's own reasoning effort, where the model knows it. */
  private effort({ reasoning }: LlmResolvedModelInfo): Pick<GenerateOptions, 'reasoningEffort'> {
    const reasoningEffort = this.session.requestHeader()?.config.reasoningEffort
    return reasoningEffort !== undefined && reasoning?.efforts.some(({ id }) => id === reasoningEffort) === true ? { reasoningEffort } : {}
  }

  private call(request: ModelRequest, signal: AbortSignal): Promise<string> {
    return withRetry(() => this.send(request, signal), {
      retries: this.retries,
      mayPass: error => error instanceof LlmError && MAY_PASS.has(error.failure.code)
        ? { retryAfterMs: error.failure.providerRetryAfterMs }
        : undefined,
      onRetry: (error, retry, waitMs) => {
        this.ctx.logger.warn(`compaction: ${request.provider}/${request.model} failed, retry ${retry} of ${this.retries} in ${(waitMs / 1_000).toFixed(1)}s: ${String(error)}`)
      },
    }, signal)
  }

  private async send(options: ModelRequest, signal: AbortSignal): Promise<string> {
    const assembler = new BlockAssembler()
    try {
      for await (const chunk of this.ctx.llm.stream({ ...options, sessionId: this.session.id, purpose: 'compaction', signal })) assembler.push(chunk)
    } catch (error) {
      throw failureOf(error)
    }
    const { finish, usage } = assembler
    if (finish.kind === 'error' || finish.kind === 'aborted') throw failureOf(LlmError.fromFailure(finish.failure))
    const output = assembler.blocks()
    this.calls.push({ provider: options.provider, model: options.model, ...limit(options.maxTokens), output, ...usage === undefined ? {} : { usage } })
    if (finish.kind === 'max-tokens') {
      const most = finish.maxTokens ?? options.maxTokens
      throw new Error(`the model stopped at its output limit${most === undefined ? '' : ` of ${most} tokens`}, reasoning included, before the summary was complete`)
    }
    const text = output.map(block => block.type === 'text' ? block.text : '').join('')
    if (text.trim() === '') throw new Error('the model answered without any text')
    return text
  }

  /** The checkpoint as the official engine commits it. */
  checkpoint(text: string): Checkpoint {
    const summary: ContentBlock[] = [{ type: 'text', text }]
    const { provider, model, maxTokens, output } = this.calls.at(-1)!
    const usage = sumUsage(this.calls)
    const cost = { provider, model, ...limit(maxTokens), summary, ...usage === undefined ? {} : { usage } }
    return this.calls.length === 1 ? { ...cost, rawOutput: output, llmStreamCall: true } : cost
  }
}
