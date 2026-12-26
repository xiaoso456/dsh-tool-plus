/**
 * Background jobs for the `ctx.jobs` seam. A job runs on its OWN `:async:`
 * shell, never the session's persistent one, so background work cannot block
 * the conversation. It leases one of the session's warm shells when there is
 * one and cold-creates otherwise: the pool is an optimization, not a dependency.
 *
 * The registry owns identity, lifecycle state, the output ring and completion
 * notices; this module streams the run into that ring and reports how it ended.
 * @module @xiaoso/dsh-tool-plus/background
 */

import { randomBytes } from 'node:crypto'
import type { JobHandle, JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { RuntimeConfig } from '../../config/settings.ts'
import { TailBuffer } from '../omp/session/streaming-output.ts'
import { createWarmShell } from './bash-executor.ts'
import { childJobsNotice } from './child-jobs.ts'
import { LineSplitter } from './notify.ts'
import { runBash, shellOptions, type BashRun } from './run.ts'
import { timedOutText } from './timeout-meta.ts'
import { applyConfiguredTruncation } from './truncate.ts'
import type { BashForegroundOutput, CollectedOutput } from './types.ts'
import { WarmShellPool } from './warm-shell.ts'

/** One warm pool per agent session, replaced when a setting its shells depend on changes. */
interface WarmPoolEntry {
  signature: string
  pool: WarmShellPool
}

const warmPools = new Map<string, WarmPoolEntry>()

/** Lazily get (or replace) the session's warm pool. */
function getWarmPool(sessionId: string, config: RuntimeConfig): WarmShellPool | undefined {
  if (!config.warmShellEnabled || config.warmShellCount <= 0) {
    closeSessionWarmShells(sessionId)
    return undefined
  }
  const options = shellOptions(config)
  const signature = JSON.stringify([config.warmShellCount, config.warmShellTtlMs, options])
  const existing = warmPools.get(sessionId)
  if (existing?.signature === signature) return existing.pool
  existing?.pool.dispose()
  const pool = new WarmShellPool({
    count: config.warmShellCount,
    ttlMs: config.warmShellTtlMs,
    create: () => createWarmShell(options),
  })
  warmPools.set(sessionId, { signature, pool })
  return pool
}

/**
 * Drop one session's warm shells (agent disposal), or every session's (plugin
 * teardown). Idle shells are aborted; shells leased to a running job are
 * unaffected and finish their run.
 */
export function closeSessionWarmShells(sessionId?: string): void {
  for (const [id, entry] of warmPools) {
    if (sessionId !== undefined && id !== sessionId) continue
    entry.pool.dispose()
    warmPools.delete(id)
  }
}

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

/** Start one background job. Cancelling it kills only its own shell. */
export function startBashJob(options: StartBashJobOptions): ManagedBashJob {
  const { sessionId, job, ...run } = options
  const abortController = new AbortController()
  const preview = new TailBuffer(run.config.outputMaxBytes)
  const notifier = run.childJobs?.notify?.watch({ id: job.id, command: run.command })
  const lines = new LineSplitter()
  let handedOff = false

  const execute = async (): Promise<BashForegroundOutput> => {
    // `acquire()` is synchronous, so two parallel jobs can never lease the same shell.
    const warmPool = getWarmPool(sessionId, run.config)
    const warmShell = warmPool?.acquire()
    // The session's first job builds the snapshot; a pool filling at the same
    // time would build it twice. Later jobs refill as soon as the lease leaves.
    if (warmPool?.initialized === true) warmPool.ensureFilled()

    let value: BashForegroundOutput
    try {
      value = await runBash({
        ...run,
        sessionKey: `${sessionId}:async:${randomBytes(4).toString('hex')}`,
        signal: abortController.signal,
        onChunk: (chunk) => {
          preview.append(chunk)
          job.append(chunk)
          if (notifier === undefined) return
          // Split even what is not reported: a line can begin before the hand-off and end after it.
          const completed = lines.push(chunk)
          if (handedOff) notifier.matchLines(completed)
        },
        ...warmShell !== undefined ? { warmShell } : {},
      })
    } catch (error) {
      // The run never adopted the lease: release its native resources now.
      if (warmShell !== undefined) void warmShell.abort().catch(() => undefined)
      throw error
    } finally {
      notifier?.close()
      warmPool?.ensureFilled()
    }

    // Appended before `done` settles, while the ring is still open. Text the
    // policy leaves alone has already been streamed.
    const text = preview.text()
    const report = applyConfiguredTruncation(text, value.output.spillPath, run.config.outputTruncate)
    if (report !== text) job.append(report)
    const children = childJobsNotice(value.backgroundJobs ?? [])
    if (children !== undefined) job.append(`${report.length === 0 || report.endsWith('\n') ? '' : '\n'}${children}\n`)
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
