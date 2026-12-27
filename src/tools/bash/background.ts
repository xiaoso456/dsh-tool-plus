/**
 * Background jobs for the `ctx.jobs` seam. A job runs on the session's shell
 * like any other command; one that runs on cannot block the conversation,
 * because commands that overlap it get a copy of that shell.
 *
 * The registry owns identity, lifecycle state, the output ring and completion
 * notices; this module streams the run into that ring and reports how it ended.
 * @module @xiaoso/dsh-tool-plus/background
 */

import type { JobHandle, JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { RuntimeConfig } from '../../config/settings.ts'
import { TailBuffer } from '../omp/session/streaming-output.ts'
import { childJobsNotice } from './child-jobs.ts'
import { LineSplitter } from './notify.ts'
import { forkNotices } from './render.ts'
import { runBash, type BashRun } from './run.ts'
import { timedOutText } from './timeout-meta.ts'
import { applyConfiguredTruncation } from './truncate.ts'
import type { BashForegroundOutput, CollectedOutput } from './types.ts'

export interface ManagedBashJob {
  /** Hooks handed to `ctx.jobs.start`'s `run()`. */
  hooks: JobHooks
  /** The caller has stopped waiting: from now on `notify` matches are reported. */
  handOff: () => void
  /** The run as a tool result, for a caller that waited it out. */
  completion: Promise<BashForegroundOutput>
  /** What the command has printed up to now, cut the way a finished result would be. */
  outputSoFar: () => Pick<CollectedOutput, 'text' | 'truncated'>
}

export interface StartBashJobOptions extends Pick<BashRun, 'command' | 'cwd' | 'deadline' | 'env' | 'config' | 'childJobs'> {
  sessionId: string
  /** The registry's producer face: everything appended here is what the model reads. */
  job: Pick<JobHandle, 'id' | 'append'>
}

/** Start one background job. Cancelling it stops only its own command. */
export function startBashJob(options: StartBashJobOptions): ManagedBashJob {
  const { sessionId, job, ...run } = options
  const abortController = new AbortController()
  const preview = new TailBuffer(run.config.outputMaxBytes)
  const notifier = run.childJobs?.notify?.watch({ id: job.id, command: run.command })
  const lines = new LineSplitter()
  let handedOff = false

  const execute = async (): Promise<BashForegroundOutput> => {
    let value: BashForegroundOutput
    try {
      value = await runBash({
        ...run,
        sessionKey: sessionId,
        signal: abortController.signal,
        onChunk: (chunk) => {
          preview.append(chunk)
          job.append(chunk)
          if (notifier === undefined) return
          // Split even what is not reported: a line can begin before the hand-off and end after it.
          const completed = lines.push(chunk)
          if (handedOff) notifier.matchLines(completed)
        },
      })
    } finally {
      notifier?.close()
    }

    // Appended before `done` settles, while the ring is still open. Text the
    // policy leaves alone has already been streamed.
    const text = preview.text()
    const report = applyConfiguredTruncation(text, value.output.spillPath, run.config.outputTruncate)
    if (report !== text) job.append(report)
    const notices = [childJobsNotice(value.backgroundJobs ?? []), ...forkNotices(value.fork)].filter(notice => notice !== undefined)
    if (notices.length > 0) job.append(`${report.length === 0 || report.endsWith('\n') ? '' : '\n'}${notices.join('\n')}\n`)
    return value
  }

  const completion = execute()
  return {
    hooks: {
      cancel: () => {
        notifier?.close()
        abortController.abort()
      },
      done: completion.then(jobOutcome, (error: unknown): JobOutcome => ({
        status: 'failed',
        detail: error instanceof Error ? error.message : String(error),
      })),
    },
    handOff: () => { handedOff = true },
    completion,
    outputSoFar: () => {
      const printed = preview.text()
      const text = applyConfiguredTruncation(printed, undefined, run.config.outputTruncate)
      return { text, truncated: text !== printed }
    },
  }
}

/** A run killed by its own deadline is a failure, not a completion (OMP `#buildCompletedResult`). */
function jobOutcome(value: BashForegroundOutput): JobOutcome {
  if (value.aborted) return { status: 'killed', detail: 'cancelled' }
  if (value.timedOut) return { status: 'failed', detail: timedOutText(value) }
  return { status: 'completed', detail: value.exitCode === null ? undefined : `exit code: ${value.exitCode}` }
}
