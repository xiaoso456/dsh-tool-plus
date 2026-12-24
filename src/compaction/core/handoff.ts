/*
 * Ported from oh-my-pi (packages/agent/src/compaction/compaction.ts and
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
import { MAX_SUMMARY_TOKENS } from './limits.ts'
import thresholdFocus from './prompts/auto-handoff-threshold-focus.md' with { type: 'text' }
import handoffDocument from './prompts/handoff-document.md' with { type: 'text' }
import { PromptTooLong, type LiveConversation } from './summary-model.ts'
import { countText } from './tokens.ts'

const INSTRUCTION = renderOmpPrompt(handoffDocument, { vars: { additionalFocus: renderOmpPrompt(thresholdFocus) } })

/** Left free in the window: our count and the provider's differ a little. */
const HEADWAY_TOKENS = 64
const SMALLEST_ANSWER_TOKENS = 1_024

/** @param timeoutSeconds - give up after this long; 0 waits as long as the model takes. */
export async function writeHandoff(conversation: LiveConversation, timeoutSeconds: number, signal: AbortSignal): Promise<string> {
  const { contextWindow = Infinity, maxOutputTokens = Infinity, promptTokens } = conversation
  const room = contextWindow - promptTokens - countText(INSTRUCTION) - HEADWAY_TOKENS
  if (room < SMALLEST_ANSWER_TOKENS) {
    throw new PromptTooLong(`the conversation (~${promptTokens} tokens) leaves no room for an answer in the ${contextWindow}-token window`)
  }
  const deadline = timeoutSeconds > 0 ? AbortSignal.timeout(timeoutSeconds * 1_000) : undefined
  const document = await conversation.continueWith(
    INSTRUCTION,
    Math.min(MAX_SUMMARY_TOKENS, maxOutputTokens, room),
    deadline === undefined ? signal : AbortSignal.any([signal, deadline]),
  ).catch((error: unknown) => {
    // Running out of time is a failure of this method, not a cancellation.
    if (deadline?.aborted === true && !signal.aborted) throw new Error(`the handoff took longer than ${timeoutSeconds} seconds`, { cause: error })
    throw error
  })
  if (!/^## Goal[ \t]*\r?$/m.test(document)) throw new Error('the model did not write a handoff document')
  return document
}
