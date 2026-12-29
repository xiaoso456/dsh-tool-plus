/*
 * Ported from oh-my-pi (packages/agent/src/compaction/compaction.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * `soft`: the conversation is written out as a transcript and a model condenses
 * it in a request of its own. When the transcript does not fit, the model takes
 * it in parts, each together with the summary of everything before.
 * @module @xiaoso/dsh-tool-plus/compaction/core/soft
 */

import { renderOmpPrompt } from '../../tools/shared/omp-prompt.ts'
import { answerSize, HISTORY_SUMMARY_TOKENS, TURN_PREFIX_SUMMARY_TOKENS } from './limits.ts'
import type { Preparation } from './prepare.ts'
import compactionSummary from './prompts/compaction-summary.md' with { type: 'text' }
import compactionTurnPrefix from './prompts/compaction-turn-prefix.md' with { type: 'text' }
import compactionUpdateSummary from './prompts/compaction-update-summary.md' with { type: 'text' }
import summarizationSystem from './prompts/summarization-system.md' with { type: 'text' }
import { PromptTooLong, type SummaryModel } from './summary-model.ts'
import { countText } from './tokens.ts'
import { escapeBoundaryTags, renderTranscript, toolResultText, type TranscriptOptions } from './transcript.ts'
import type { AgentMessage, ToolResultMessage } from './upstream.ts'

const SYSTEM = renderOmpPrompt(summarizationSystem)
const FIRST = renderOmpPrompt(compactionSummary)
const UPDATE = renderOmpPrompt(compactionUpdateSummary)
const TURN_PREFIX = renderOmpPrompt(compactionTurnPrefix)

const UNKNOWN_WINDOW_TOKENS = 200_000
/** Upstream's fixed cap for one tool result. Here it is a setting, and off by default. */
const UPSTREAM_OUTPUT_MAX_CHARS = 2_000

export interface SoftOptions extends TranscriptOptions {
  /** The most the model may write for one summary; 0 for no limit of ours. */
  readonly summaryMaxTokens: number
}

export interface Summary {
  readonly text: string
  /** Tool results the model only saw the start of. */
  readonly shortened: readonly ToolResultMessage[]
}

function longerThan(messages: readonly AgentMessage[], maxChars: number): ToolResultMessage[] {
  return messages.filter((message): message is ToolResultMessage => message.role === 'toolResult' && toolResultText(message).length > maxChars)
}

/** Tokens one request may hold. A fifth stays free: our count and the provider's differ by a few percent. */
function inputBudget({ contextWindow = UNKNOWN_WINDOW_TOKENS }: SummaryModel, answerTokens: number): number {
  return Math.max(1, Math.floor(contextWindow * 0.8) - answerTokens)
}

/** The smallest part worth sending after a refusal for length. */
function smallestPart(contextWindow: number): number {
  return Math.min(16_384, Math.max(1_024, Math.floor(contextWindow / 8)))
}

/** Cut one part to size. Only a single message larger than a whole request ever needs it. */
function clamp(text: string, budget: number, size: number): string {
  const keep = Math.max(1_024, Math.floor(text.length * budget * 0.95 / size))
  return size <= budget || keep >= text.length
    ? text
    : `${text.slice(0, keep)}\n\n[... ${text.length - keep} more characters truncated]`
}

function historyQuestion(transcript: string, previousSummary: string): string {
  return `<conversation>\n${transcript}\n</conversation>\n\n`
    + (previousSummary === '' ? FIRST : `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n${UPDATE}`)
}

async function summarizeHistory(
  messages: readonly AgentMessage[],
  previousSummary: string | undefined,
  model: SummaryModel,
  options: SoftOptions,
  signal: AbortSignal,
): Promise<Summary> {
  const smallest = smallestPart(model.contextWindow ?? UNKNOWN_WINDOW_TOKENS)
  const { maxTokens, roomTokens } = answerSize(options.summaryMaxTokens, model.maxOutputTokens, HISTORY_SUMMARY_TOKENS)
  let total = inputBudget(model, roomTokens)

  const sizes: number[] = []
  const sizeOf = (index: number): number => sizes[index] ??= countText(renderTranscript([messages[index]!], options))
  const nextPart = (start: number, budget: number) => {
    let end = start
    for (let size = 0; end < messages.length && (end === start || size + sizeOf(end) <= budget);) size += sizeOf(end++)
    for (;; end -= 1) {
      const text = renderTranscript(messages.slice(start, end), options)
      const size = countText(text)
      if (size <= budget || end <= start + 1) return { text, size, end }
    }
  }

  let summary = previousSummary ?? ''
  let start = 0
  do {
    signal.throwIfAborted()
    const carried = escapeBoundaryTags(summary)
    const carriedTokens = countText(carried)
    const budget = Math.max(1, total - carriedTokens)
    const { text, size, end } = nextPart(start, budget)
    try {
      summary = await model.ask(SYSTEM, historyQuestion(clamp(text, budget, size), carried), maxTokens, signal)
      start = end
    } catch (error) {
      // The model may accept less than its catalog says. Halve what was sent
      // rather than the plan, so the real limit is found in a few steps.
      const sent = Math.min(size, budget)
      if (!(error instanceof PromptTooLong) || sent <= smallest) throw error
      total = carriedTokens + Math.max(smallest, Math.floor(sent / 2))
    }
  } while (start < messages.length)
  return { text: summary, shortened: longerThan(messages, options.outputMaxChars) }
}

/** The start of a turn goes into one request, so its tool results give way when they are too much for it. */
async function summarizeTurnPrefix(
  messages: readonly AgentMessage[],
  model: SummaryModel,
  options: SoftOptions,
  signal: AbortSignal,
): Promise<Summary> {
  const { maxTokens, roomTokens } = answerSize(options.summaryMaxTokens, model.maxOutputTokens, TURN_PREFIX_SUMMARY_TOKENS)
  const ask = async (transcript: string, outputMaxChars: number): Promise<Summary> => ({
    text: await model.ask(SYSTEM, `<conversation>\n${transcript}\n</conversation>\n\n${TURN_PREFIX}`, maxTokens, signal),
    shortened: longerThan(messages, outputMaxChars),
  })
  const transcript = renderTranscript(messages, options)
  const canShorten = options.outputMaxChars > UPSTREAM_OUTPUT_MAX_CHARS
  if (!canShorten || countText(transcript) <= inputBudget(model, roomTokens)) {
    try {
      return await ask(transcript, options.outputMaxChars)
    } catch (error) {
      if (!canShorten || !(error instanceof PromptTooLong)) throw error
    }
  }
  return ask(renderTranscript(messages, { ...options, outputMaxChars: UPSTREAM_OUTPUT_MAX_CHARS }), UPSTREAM_OUTPUT_MAX_CHARS)
}

/** Summarize what a compaction replaces. A turn the cut goes through is summarized on its own, beside the history. */
export async function summarize(
  { history, turnPrefix, previousSummary }: Preparation,
  model: SummaryModel,
  options: SoftOptions,
  signal: AbortSignal,
): Promise<Summary> {
  if (turnPrefix.length === 0) return summarizeHistory(history, previousSummary, model, options, signal)

  // The first failure stops the other request, and both have ended before it is reported.
  const failure = new AbortController()
  const both = AbortSignal.any([signal, failure.signal])
  const requests = [
    history.length === 0 && previousSummary === undefined
      ? Promise.resolve<Summary>({ text: 'No prior history.', shortened: [] })
      : summarizeHistory(history, previousSummary, model, options, both),
    summarizeTurnPrefix(turnPrefix, model, options, both),
  ] as const
  const [before, prefix] = await Promise.all(requests).catch(async (error: unknown) => {
    failure.abort(error)
    await Promise.allSettled(requests)
    throw error
  })
  return {
    text: `${before.text}\n\n---\n\n**Turn Context (split turn):**\n\n${prefix.text}`,
    shortened: [...before.shortened, ...prefix.shortened],
  }
}
