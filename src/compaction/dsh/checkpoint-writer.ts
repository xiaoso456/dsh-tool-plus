/**
 * One checkpoint, written by the method asked for. What it reads is taken from
 * the session when the writer is made, so it can work beside the conversation.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/checkpoint-writer
 */

import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { CompactionConfig } from '../../config/settings.ts'
import type { CompactionMethodId } from '../../config/fields.ts'
import { withFileList } from '../core/file-list.ts'
import { introduceHandoff, writeHandoff } from '../core/handoff.ts'
import { withHistoryNote } from '../core/history-note.ts'
import { renderOriginals } from '../core/originals.ts'
import type { Preparation } from '../core/prepare.ts'
import { summarize, type Summary } from '../core/soft.ts'
import { countMessage } from '../core/tokens.ts'
import { toolResultText } from '../core/transcript.ts'
import { CheckpointCalls } from './checkpoint-calls.ts'
import { keepText } from './kept-files.ts'
import { sessionLogNote } from './session-log.ts'
import { callsBefore } from './session-view.ts'
import type { Checkpoint, ModelRoute } from './types.ts'

/** The methods that have a model write the checkpoint. */
export type WritingMethodId = Exclude<CompactionMethodId, 'shake'>

export interface CheckpointJob {
  readonly ctx: Context
  readonly session: Session
  readonly settings: CompactionConfig
  /** The model that holds the conversation. */
  readonly live: ModelRoute
  /** Models for a summary of its own, first choice first. */
  readonly summaryModels: readonly ModelRoute[]
  readonly preparation: Preparation
  /** The first message that stays. */
  readonly firstKept: SessionSeq
  /** What a handoff continues: the whole conversation, system prompt first. */
  readonly conversation: GenerateOptions['messages']
  readonly promptTokens: number
}

/** The summary, saying where the tool results are that its model only saw the start of. */
async function withShortened({ ctx, session }: CheckpointJob, { text, shortened }: Summary): Promise<string> {
  const path = shortened.length === 0
    ? undefined
    : await keepText(ctx, session, renderOriginals(shortened.map(message => ({ label: message.toolName, tokens: countMessage(message), text: toolResultText(message) }))))
  return path === undefined ? text : `${text}\n\nTool outputs that were shortened for this summary are complete in ${path}`
}

async function writeSoft(job: CheckpointJob, calls: CheckpointCalls, signal: AbortSignal): Promise<string> {
  const { ctx, settings: { soft, summaryMaxTokens }, preparation, summaryModels } = job
  let failure: unknown
  for (const route of summaryModels) {
    try {
      return await withShortened(job, await summarize(preparation, await calls.model(route, signal), { ...soft, summaryMaxTokens }, signal))
    } catch (error) {
      signal.throwIfAborted()
      failure = error
      if (route !== summaryModels.at(-1)) ctx.logger.warn(`compaction: ${route.provider}/${route.model} could not write the summary, trying the next model: ${String(error)}`)
    }
  }
  throw failure
}

export async function writeCheckpoint(method: WritingMethodId, job: CheckpointJob, signal: AbortSignal): Promise<Checkpoint> {
  const { ctx, session, settings, live, conversation, promptTokens, firstKept } = job
  const calls = new CheckpointCalls(ctx, session, settings.retries)
  const note = settings.historyPath ? await sessionLogNote(ctx, session) : undefined
  const complete = (text: string): string => withHistoryNote(withFileList(text, callsBefore(session, firstKept)), note)
  if (method === 'soft') return calls.checkpoint(complete(await writeSoft(job, calls, signal)))
  const document = await writeHandoff(await calls.conversation(live, conversation, promptTokens, signal), { timeoutSeconds: settings.handoffTimeoutSeconds, maxTokens: settings.summaryMaxTokens }, signal)
  return calls.checkpoint(introduceHandoff(complete(document)))
}
