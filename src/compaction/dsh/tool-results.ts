/**
 * Shorter tool results in place of the ones the session holds: the official
 * pruner's own pair of events. The log keeps every original.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/tool-results
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-compaction'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import type { Session, ToolResultMessage } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-token-meter'
import { pruneSupersededToolResults, readToolSupersedeKey, DEFAULT_PRUNE_CONFIG, type SessionMessageEntry, type ShakeConfig, type ToolResultMessage as AgentToolResult } from '../core/upstream.ts'
import { changedEntries, editable, shakeToolResults } from '../core/shake.ts'
import { tokenizer } from '../core/tokens.ts'
import { readTargetOf } from '../../tools/omp/tools/read-arguments.ts'
import { keepText, isKeptFile } from './kept-files.ts'
import { isCompleteRead, seqOf, toContent, viewSession } from './session-view.ts'

/** Past this the provider's cache is cold, and rewriting older messages costs nothing. */
const IDLE_FLUSH_MS = 90 * 60_000

function replaceResults(ctx: Context, session: Session, changed: readonly SessionMessageEntry[]): void {
  for (const entry of changed) {
    const seq = seqOf(entry)
    // oxlint-disable-next-line typescript/no-deprecated -- the official pruner reads the log the same way; there is no successor yet.
    const event = session.eventAt(seq)
    if (event?.type !== 'tool/result') continue
    const original = session.deriveEventMessage(event) as ToolResultMessage
    // The price of what goes, then its replacement.
    session.append('compaction/prune', {
      shadowedRange: { start: seq, end: seq },
      shadowedSeqs: [seq],
      shadowedTokenCount: ctx.tokenMeter.estimateMessage(original),
    })
    session.append('tool/result', {
      ...event.data,
      message: freezeMessage<ToolResultMessage>({ ...original, content: toContent(entry.message as AgentToolResult) }),
    }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
  }
}

/** Run upstream's shake. Resolves to the tokens it freed. */
export async function shakeSession(ctx: Context, session: Session, config: ShakeConfig, signal: AbortSignal): Promise<number> {
  const generation = session.surface.replaceGeneration
  const { changed, tokensFreed } = await shakeToolResults(viewSession(session).entries, config, {
    keep: text => keepText(ctx, session, text),
    isKeptFile,
  })
  signal.throwIfAborted()
  if (session.surface.replaceGeneration !== generation) throw new Error('the conversation changed while tool results were being shortened')
  replaceResults(ctx, session, changed)
  return tokensFreed
}

/**
 * Drop reads of a file that a newer read replaced. Upstream does it only where
 * the provider's cache loses little: near the end, or after a long pause.
 */
export function dropSupersededReads(ctx: Context, session: Session, cacheLookbackPositions: number | undefined): void {
  const { entries } = viewSession(session)
  const edited = entries.map(editable)
  pruneSupersededToolResults(edited, tokenizer, {
    // Upstream finds the lines in `path`; our read also takes them as arguments of their own.
    supersedeKey: (tool, args) => readToolSupersedeKey(tool, tool === 'read' ? { path: readTargetOf(args) } : args),
    supersedeComplete: isCompleteRead,
    protectedTools: DEFAULT_PRUNE_CONFIG.protectedTools,
    idleFlushMs: IDLE_FLUSH_MS,
    ...cacheLookbackPositions === undefined ? {} : { cacheLookbackPositions },
  })
  replaceResults(ctx, session, changedEntries(entries, edited))
}
