/**
 * What goes into and comes out of the official engine's `summarize()`, its one
 * extension point. The package does not export these types.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/types
 */

import type { ContentBlock, RequestMessage, TokenUsage, ToolSchema } from '@deepseek-ai/dsh-llm'

/** The conversation as the model saw it: system prompt, tools, messages. */
export interface Conversation {
  readonly tools?: readonly ToolSchema[]
  readonly messages: readonly RequestMessage[]
  /** The host's estimate of both. */
  readonly inputTokens: number
}

export interface ModelRoute {
  readonly provider: string
  readonly model: string
}

/** Checkpoint text and what the log records about how it was made. */
export type Checkpoint = ModelRoute & {
  summary: ContentBlock[]
  maxTokens?: number
  usage?: TokenUsage
} & (
  /** Exactly one model call wrote it. */
  | { rawOutput: ContentBlock[]; llmStreamCall: true }
  | { rawOutput?: ContentBlock[] | undefined; llmStreamCall?: undefined }
)
