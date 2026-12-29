/**
 * The models a compaction talks to, as the methods see them.
 * @module @xiaoso/dsh-tool-plus/compaction/core/summary-model
 */

/** The model has no room for the request, by our own count or by its answer. */
export class PromptTooLong extends Error {}

/** Answers one question of its own, outside any conversation. */
export interface SummaryModel {
  /** Undefined when nobody declared it. */
  readonly contextWindow: number | undefined
  readonly maxOutputTokens: number | undefined
  /** Rejects with {@link PromptTooLong} when the question does not fit, and when the answer is cut off. */
  ask(system: string, question: string, maxTokens: number | undefined, signal: AbortSignal): Promise<string>
}

/** The conversation as it is now, with the model that holds it. */
export interface LiveConversation {
  readonly contextWindow: number | undefined
  readonly maxOutputTokens: number | undefined
  /** Size of the next request, system prompt and tools included. */
  readonly promptTokens: number
  /** Let the model go on from here. The request starts with bytes the provider has already cached. */
  continueWith(instruction: string, maxTokens: number | undefined, signal: AbortSignal): Promise<string>
}
