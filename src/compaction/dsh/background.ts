/**
 * Checkpoints written while the conversation goes on, at most one per session.
 * Nothing here writes to a session.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/background
 */

import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { Checkpoint } from './types.ts'

export interface BackgroundRun {
  /** The checkpoint covers everything before this message. */
  readonly firstKept: SessionSeq
  /** Length of the log when it began. */
  readonly revision: number
  readonly contextTokens: number
  /** Set once it is written. */
  readonly checkpoint: Checkpoint | undefined
}

export class BackgroundRuns {
  private readonly runs = new WeakMap<Session, BackgroundRun>()
  private readonly aborts = new Map<BackgroundRun, AbortController>()

  get(session: Session): BackgroundRun | undefined {
    return this.runs.get(session)
  }

  /** A failed run leaves nothing behind, so the next step may start another. */
  start(
    session: Session,
    begin: Omit<BackgroundRun, 'checkpoint' | 'revision'>,
    write: (signal: AbortSignal) => Promise<Checkpoint>,
    onFailure: (error: unknown) => void,
  ): void {
    this.drop(session)
    const run: { -readonly [K in keyof BackgroundRun]: BackgroundRun[K] } = { ...begin, revision: session.seq, checkpoint: undefined }
    const abort = new AbortController()
    this.runs.set(session, run)
    this.aborts.set(run, abort)
    write(abort.signal).then(
      (checkpoint) => { run.checkpoint = checkpoint },
      (error: unknown) => {
        if (this.runs.get(session) === run) this.runs.delete(session)
        if (!abort.signal.aborted) onFailure(error)
      },
    ).finally(() => { this.aborts.delete(run) })
  }

  /** Forget the session's run, and stop it when it is still being written. */
  drop(session: Session): void {
    const run = this.runs.get(session)
    if (run === undefined) return
    this.runs.delete(session)
    this.aborts.get(run)?.abort(new Error('the summary in the background is no longer needed'))
  }

  /** Stop everything still being written. */
  stop(): void {
    for (const abort of this.aborts.values()) abort.abort(new Error('the compaction engine was unloaded'))
  }
}
