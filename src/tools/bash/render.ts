/**
 * Model-facing result rendering for the bash-plus tool: output body, wall
 * time, minimization/truncation notices, then the exit-status marker the dsh
 * presentation layer parses back into a terminal pill.
 *
 * Marker contract (shared with `dsh-tool-bash`): `[exit code: N]` and
 * `[killed by signal: X]` MUST be the final line of the rendered text —
 * `parseExitStatus` anchors there. Other notices stay in the body.
 * @module @xiaoso/dsh-tool-plus/render
 */

import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import { outputMeta } from '../omp/tools/output-meta.ts'
import { childJobsNotice } from './child-jobs.ts'
import { clampNotice, timedOutText, type TimeoutDetails } from './timeout-meta.ts'
import type { ShellForkOutcome } from './bash-executor.ts'
import type { BashForegroundOutput, CollectedOutput } from './types.ts'

/** Format a byte count for human-readable display. */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

/** A shorter run says nothing about its duration (OMP `WALL_TIME_NOTICE_MIN_MS`). */
const WALL_TIME_NOTICE_MIN_MS = 1_000

/** How long a run took, or nothing when it was quick (OMP `formatWallTimeNotice`). */
function formatWallTimeNotice(wallTimeMs: number): string {
  return wallTimeMs < WALL_TIME_NOTICE_MIN_MS ? '' : `[took ${(wallTimeMs / 1_000).toFixed(2)}s]`
}

/**
 * The model-facing text of a call that became a job: its output so far, then the
 * notice (OMP `#buildBackgroundStartResult`, `formatBackgroundNotice`). "job" is ours:
 * it is what dsh calls the id in its completion notice and in `job_output`'s `job_id`.
 */
export function renderBackgroundStart(
  jobId: string, soFar: string, deadline: TimeoutDetails, options: { notifyPattern?: string; byUser?: boolean } = {},
): string {
  const { notifyPattern, byUser = false } = options
  const lines: string[] = []
  const output = soFar.trimEnd()
  if (output.length > 0) lines.push(output, '')
  const notices = [clampNotice(deadline), notifyPattern === undefined ? undefined : `[/${notifyPattern}/ matches arrive as follow-ups]`]
    .filter(notice => notice !== undefined)
  if (notices.length > 0) lines.push(...notices, '')
  const limit = deadline.timeoutSeconds === undefined ? 'no deadline' : `deadline ${deadline.timeoutSeconds}s total`
  lines.push(`[backgrounded as job ${jobId}${byUser ? ' (moved to background by the user)' : ''}, ${limit}; result arrives as follow-up; never poll]`)
  return lines.join('\n')
}

/** What the next command has to do without because this one ran on a copy of a busy shell (OMP's wording). */
export function forkNotices(fork: ShellForkOutcome | undefined): string[] {
  if (fork === undefined) return []
  return [
    ...fork.carried ? [] : ['[shell busy; state not kept]'],
    ...fork.jobs ? ["[jobs invisible to later bash calls' wait, jobs and %N]"] : [],
  ]
}

/** Whether a result's text is such a hand-off; sessions recorded up to 0.4.0-beta.7 begin with another wording. */
export function isBackgroundStart(text: string): boolean {
  return /(?:^|\n)\[backgrounded as job [^\n]+; never poll\]$/.test(text) || text.startsWith('Backgrounded as job')
}

/**
 * The OMP-form truncation notice: line-range accounting (head+tail ranges for
 * middle elision, shown range for one-sided truncation) plus elided stats,
 * then the spill-file pointer and a read-back hint. Range reconstruction rides
 * the shared OMP algorithm (`outputMeta().truncationFromSummary`), with the
 * spill-file path added: a spill file is a plain file the read tool pages
 * through with `:N-M`.
 * @returns the notice lines, or `undefined` when output was not truncated.
 */
function formatTruncationNotice(value: CollectedOutput): string[] | undefined {
  if (!value.truncated) return undefined
  const totalLines = value.totalLines ?? 0
  const outputLines = value.outputLines ?? 0
  const totalBytes = value.totalBytes ?? 0
  const outputBytes = value.outputBytes ?? 0
  const meta = outputMeta()
    .truncationFromSummary(
      {
        output: '',
        truncated: true,
        totalLines,
        totalBytes,
        outputLines,
        outputBytes,
        elidedLines: value.elidedLines,
        elidedBytes: value.elidedBytes,
      },
      { direction: 'tail' },
    )
    .get()?.truncation
  let body: string
  if (meta !== undefined && meta.direction === 'middle' && meta.headRange !== undefined && meta.tailRange !== undefined) {
    const elidedLines = meta.elidedLines ?? Math.max(0, totalLines - outputLines)
    const elidedBytes = meta.elidedBytes ?? Math.max(0, totalBytes - outputBytes)
    body = `Showing lines ${meta.headRange.start}-${meta.headRange.end} and ${meta.tailRange.start}-${meta.tailRange.end}`
      + ` of ${totalLines}; ${elidedLines.toLocaleString()} middle line${elidedLines === 1 ? '' : 's'} (${formatBytes(elidedBytes)}) elided`
  } else if (meta !== undefined && meta.shownRange !== undefined && meta.shownRange.end >= meta.shownRange.start) {
    body = `Showing lines ${meta.shownRange.start}-${meta.shownRange.end} of ${totalLines}`
  } else {
    body = `Showing ${outputLines} of ${totalLines} lines`
  }
  const lines = [`[output truncated: ${body}. Full output: ${value.spillPath ?? '(unavailable)'}]`]
  if (value.spillPath !== undefined) {
    lines.push(`Re-read elided ranges from the full-output file with the read tool, e.g. "${value.spillPath}:<start>-<end>".`)
  }
  return lines
}

/**
 * Shape one completed run into the text the model sees. Non-zero exits are
 * reported, not errored — the model decides how to react; only infrastructure
 * failures (spawn errors, aborts) surface as isError results.
 * @param value - the completed foreground run.
 * @returns the model-facing text: output body (or `(no output)`), then wall
 *   time when it was worth naming, minimization/truncation notices, timeout marker, and finally the
 *   exit-status marker on its own line.
 */
export function renderBashResult(value: BashForegroundOutput): string {
  let body = value.output.text
  if (body.length === 0) body = '(no output)'

  const notices: string[] = []
  const wallTime = formatWallTimeNotice(value.wallTimeMs)
  if (value.minimized !== undefined) {
    const originalPart = value.output.originalSpillPath !== undefined ? `; original saved to ${value.output.originalSpillPath}` : ''
    notices.push(
      `[output minimized by ${value.minimized.filter}: ${formatBytes(value.minimized.inputBytes)} → ${formatBytes(value.minimized.outputBytes)}${originalPart}]`,
    )
  }
  const truncation = formatTruncationNotice(value.output)
  if (truncation !== undefined) notices.push(...truncation)
  else if (value.output.spillPath !== undefined) notices.push(`[full raw stream saved: ${value.output.spillPath}]`)
  if (value.rmSafeInjectionFailed === true) {
    notices.push('[Safe rm injection failed: rm deletes permanently — use `command rm` to bypass]')
  }
  // The model must know which deadline actually governed the run.
  const clamp = clampNotice(value)
  if (clamp !== undefined) notices.push(clamp)
  const children = childJobsNotice(value.backgroundJobs ?? [])
  if (children !== undefined) notices.push(children)
  notices.push(...forkNotices(value.fork))

  const markers: string[] = []
  if (value.timedOut) {
    markers.push(`[${timedOutText(value)}]`)
  } else if (value.stoppedByUser === true) {
    markers.push('[stopped by the user]')
  } else if (value.exitCode !== 0) {
    markers.push(`[exit code: ${value.exitCode}]`)
  }

  const lines = [body, wallTime, ...notices, ...markers].filter(line => line.length > 0)
  return lines.join('\n')
}

export { parseExitStatus }
