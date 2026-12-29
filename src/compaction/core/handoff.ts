/*
 * Ported from oh-my-pi (packages/agent/src/compaction/{compaction,messages}.ts and
 * packages/coding-agent/src/session/compaction/handoff.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * `handoff`: the model writes a handoff document at the end of the conversation
 * it is in. It sees everything as it was, reasoning and images included, and the
 * provider reuses its cache for all of it.
 * @module @xiaoso/dsh-tool-plus/compaction/core/handoff
 */

import { renderOmpPrompt } from '../../tools/shared/omp-prompt.ts'
import thresholdFocus from './prompts/auto-handoff-threshold-focus.md' with { type: 'text' }
import handoffDocument from './prompts/handoff-document.md' with { type: 'text' }
import handoffContext from './prompts/handoff-summary-context.md' with { type: 'text' }
import { PromptTooLong, type LiveConversation } from './summary-model.ts'
import { countText } from './tokens.ts'

const INSTRUCTION = renderOmpPrompt(handoffDocument, { vars: { additionalFocus: renderOmpPrompt(thresholdFocus) } })

// Split around the document, so rendering the prompt never reformats what the model wrote.
const SLOT = '{document}'
const [INTRODUCTION, CLOSING] = renderOmpPrompt(handoffContext, { vars: { summary: SLOT } }).split(SLOT) as [string, string]

/**
 * The document as its successor gets it. It is written as instructions, so
 * without the introduction the successor takes its next steps for something the
 * user just asked for.
 */
export function introduceHandoff(document: string): string {
  return INTRODUCTION + document + CLOSING
}

/** The document again, for the summary that updates it. A summary of another kind stays as it is. */
export function withoutIntroduction(summary: string): string {
  return /<handoff>\n([\s\S]*)\n<\/handoff>\s*$/.exec(summary)?.[1] ?? summary
}

/** Left free in the window: our count and the provider's differ a little. */
const HEADWAY_TOKENS = 64
const SMALLEST_ANSWER_TOKENS = 1_024

export interface HandoffOptions {
  /** Give up after this long; 0 waits as long as the model takes. */
  readonly timeoutSeconds: number
  /** The most the model may write; 0 for no limit of ours. */
  readonly maxTokens: number
}

export async function writeHandoff(conversation: LiveConversation, { timeoutSeconds, maxTokens }: HandoffOptions, signal: AbortSignal): Promise<string> {
  const { contextWindow = Infinity, maxOutputTokens = Infinity, promptTokens } = conversation
  const room = contextWindow - promptTokens - countText(INSTRUCTION) - HEADWAY_TOKENS
  if (room < SMALLEST_ANSWER_TOKENS) {
    throw new PromptTooLong(`the conversation (~${promptTokens} tokens) leaves no room for an answer in the ${contextWindow}-token window`)
  }
  const most = Math.min(maxTokens > 0 ? maxTokens : Infinity, maxOutputTokens, room)
  const deadline = timeoutSeconds > 0 ? AbortSignal.timeout(timeoutSeconds * 1_000) : undefined
  const document = await conversation.continueWith(
    INSTRUCTION,
    Number.isFinite(most) ? most : undefined,
    deadline === undefined ? signal : AbortSignal.any([signal, deadline]),
  ).catch((error: unknown) => {
    // Running out of time is a failure of this method, not a cancellation.
    if (deadline?.aborted === true && !signal.aborted) throw new Error(`the handoff took longer than ${timeoutSeconds} seconds`, { cause: error })
    throw error
  })
  if (!/^## Goal[ \t]*\r?$/m.test(document)) throw new Error('the model did not write a handoff document')
  return document
}
