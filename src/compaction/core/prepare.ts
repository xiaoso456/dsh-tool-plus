/*
 * Ported from oh-my-pi (packages/agent/src/compaction/compaction.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * What a compaction replaces and what it keeps.
 * @module @xiaoso/dsh-tool-plus/compaction/core/prepare
 */

import { countMessage, countMessages } from './tokens.ts'
import type { AgentMessage } from './upstream.ts'

export interface Preparation {
  /** Messages before this one are replaced. */
  readonly firstKept: number
  /** Whole turns to summarize. */
  readonly history: readonly AgentMessage[]
  /** The start of the turn the cut goes through. */
  readonly turnPrefix: readonly AgentMessage[]
  /** The summary an earlier compaction left. */
  readonly previousSummary: string | undefined
}

export interface CutOptions {
  readonly keepTokens: number
  /** Prompt size the provider reported for the last answer since the previous compaction. */
  readonly billedPromptTokens: number | undefined
  /** Whether the conversation may be cut before this message. */
  canCutBefore(index: number): boolean
}

/** Divide the messages before `firstKept` into whole turns and the start of the turn the cut goes through. */
export function splitAt(messages: readonly AgentMessage[], firstKept: number, previousSummary: string | undefined): Preparation {
  const keepsWholeTurn = firstKept >= messages.length || messages[firstKept]!.role === 'user'
  const turnStart = keepsWholeTurn ? -1 : messages.findLastIndex((message, index) => index < firstKept && message.role === 'user')
  const historyEnd = turnStart === -1 ? firstKept : turnStart
  return {
    firstKept,
    history: messages.slice(0, historyEnd),
    turnPrefix: messages.slice(historyEnd, firstKept),
    previousSummary,
  }
}

/**
 * Keep the most recent whole groups that fit, and always the newest one. A cut
 * stands before a user or an assistant message, never before a tool result.
 * Undefined when nothing stands before it.
 */
export function prepareCompaction(
  messages: readonly AgentMessage[],
  previousSummary: string | undefined,
  { keepTokens, billedPromptTokens, canCutBefore }: CutOptions,
): Preparation | undefined {
  // The provider counts more than the messages hold: the system prompt, the
  // tools, its own framing. Scale the budget by what it actually reported.
  const ratio = billedPromptTokens === undefined ? 0 : billedPromptTokens / countMessages(messages)
  const budget = Number.isFinite(ratio) && ratio > 1 ? Math.max(1, Math.floor(keepTokens / ratio)) : keepTokens

  let firstKept = 0
  let kept = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!
    kept += countMessage(message)
    if ((message.role !== 'user' && message.role !== 'assistant') || !canCutBefore(index)) continue
    if (firstKept > 0 && kept > budget) break
    firstKept = index
  }
  return firstKept === 0 ? undefined : splitAt(messages, firstKept, previousSummary)
}
