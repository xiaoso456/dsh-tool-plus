/*
 * Ported from oh-my-pi (packages/agent/src/compaction/compaction.ts and
 * packages/coding-agent/src/session/speculation-lead.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * The sizes one model's compaction works with.
 * @module @xiaoso/dsh-tool-plus/compaction/core/limits
 */

const DEFAULT_RESERVE_TOKENS = 16_384
/** A pass has done its work when the context is at or below this share of the threshold. */
const RECOVERY_BAND = 0.8

const LEAD_FRACTION = 0.125
const LEAD_MIN_TOKENS = 8_192
const LEAD_MAX_TOKENS = 32_000

/** What upstream lets a summary take. Here it is only the room a request leaves for one, see {@link answerSize}. */
export const HISTORY_SUMMARY_TOKENS = Math.floor(0.8 * DEFAULT_RESERVE_TOKENS)
export const TURN_PREFIX_SUMMARY_TOKENS = Math.floor(0.5 * DEFAULT_RESERVE_TOKENS)

export interface AnswerSize {
  /** The most the model may write, its reasoning included; undefined leaves it to the provider. */
  readonly maxTokens: number | undefined
  /** What to keep free for it when the input is planned. */
  readonly roomTokens: number
}

/**
 * How long an answer may get, and how much of the window to plan for it.
 *
 * Upstream uses one number for both. A model does not know its limit and does
 * not write less because of it: a small one only cuts off what would have been
 * a good summary, and that fails the compaction. So without a configured limit
 * the model's own counts, while the plan stays at what a summary usually takes:
 * planning for the model's own limit would split conversations that fit.
 * @param configured - the user's limit; 0 for none.
 */
export function answerSize(configured: number, maxOutputTokens: number | undefined, usualTokens: number): AnswerSize {
  if (configured <= 0) return { maxTokens: maxOutputTokens, roomTokens: Math.min(usualTokens, maxOutputTokens ?? Infinity) }
  const maxTokens = Math.min(configured, maxOutputTokens ?? Infinity)
  return { maxTokens, roomTokens: maxTokens }
}

export interface LimitOptions {
  readonly contextWindow: number
  /** Compact when the context is larger than this. */
  readonly thresholdTokens: number
  /** Recent conversation to keep word for word. */
  readonly keepTokens: number
  /** How far below the threshold to start writing ahead; 0 takes upstream's rule. */
  readonly leadTokens: number
}

export interface Limits {
  readonly contextWindow: number
  readonly thresholdTokens: number
  /** Where a pass must land, so the next one is not due at once. */
  readonly recoveryTokens: number
  /** {@link LimitOptions.keepTokens}, or what the recovery band has room for. */
  readonly keepTokens: number
  /** From here on a summary is written in the background. */
  readonly backgroundTokens: number
  /** Up to here a compaction that is due waits for the one in the background. */
  readonly graceTokens: number
  /** Growth after which a finished background summary is written again. */
  readonly refreshTokens: number
  /** What fits after the provider refused a request for its length. */
  readonly promptTokens: number
}

/** 15% of the window or the fixed reserve, whichever is larger, except where that leaves no room. */
function reserveTokens(contextWindow: number): number {
  const proportional = Math.max(1, Math.floor(contextWindow * 0.15))
  const reserve = Math.max(proportional, DEFAULT_RESERVE_TOKENS)
  return reserve >= contextWindow - proportional ? proportional : reserve
}

/** A configured percentage, as upstream reads it. */
export function percentThreshold(contextWindow: number, percent: number): number {
  return Math.floor(contextWindow * (Math.min(99, Math.max(1, percent)) / 100))
}

/** A configured fixed size, as upstream reads it: one the window cannot hold falls back to the default rule. */
export function fixedThreshold(contextWindow: number, tokens: number): number {
  return tokens >= contextWindow
    ? Math.max(0, Math.min(contextWindow - 1, contextWindow - reserveTokens(contextWindow)))
    : Math.max(1, tokens)
}

export function resolveLimits(options: LimitOptions): Limits {
  const { contextWindow, thresholdTokens } = options
  const recoveryTokens = Math.floor(thresholdTokens * RECOVERY_BAND)
  const summaryTokens = Math.min(reserveTokens(contextWindow), DEFAULT_RESERVE_TOKENS)
  // The kept tail gives way, not the threshold: it gets what the band leaves
  // after the summary, or half the band when the summary alone could fill it.
  const tailTokens = recoveryTokens > summaryTokens ? recoveryTokens - summaryTokens : Math.floor(recoveryTokens / 2)
  const leadTokens = options.leadTokens > 0
    ? options.leadTokens
    : Math.min(LEAD_MAX_TOKENS, Math.max(LEAD_MIN_TOKENS, Math.floor(thresholdTokens * LEAD_FRACTION)))
  return {
    contextWindow,
    thresholdTokens,
    recoveryTokens,
    keepTokens: Math.min(options.keepTokens, Math.max(1, tailTokens)),
    backgroundTokens: thresholdTokens - leadTokens,
    graceTokens: Math.min(thresholdTokens + leadTokens, contextWindow - LEAD_MIN_TOKENS),
    refreshTokens: Math.max(options.keepTokens, leadTokens),
    promptTokens: contextWindow - reserveTokens(contextWindow),
  }
}
