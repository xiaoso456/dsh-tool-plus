/**
 * The bash tool's arguments and result values.
 * @module @xiaoso/dsh-tool-plus/types
 */

import type { ShellForkOutcome } from './bash-executor.ts'

/** Parsed tool arguments; execute validates value constraints absent from ParameterSchemaSpec. */
export interface BashToolArgs {
  command: string
  /** Optional one-line intent shown in the UI; absent is valid. */
  description?: string
  /** Deadline in seconds (OMP semantics): 0 disables, omitted means the configured default. */
  timeout?: number
  /** Working directory for this call (OMP `cwd`); relative paths resolve against the session cwd. */
  cwd?: string
  /** Explicit background execution (OMP `async`). */
  async?: boolean
  /** Regex for output lines to report while a background job runs (OMP `notify`). */
  notify?: string
}

/** Minimizer facts surfaced with a foreground result. */
export interface MinimizedOutputInfo {
  filter: string
  inputBytes: number
  outputBytes: number
}

/** One collected output stream (single merged stdout+stderr, like the native Shell). */
export interface CollectedOutput {
  text: string
  truncated: boolean
  /** Path of the spill file mirroring the full raw output stream, when one was created. */
  spillPath?: string
  /** Path holding the pre-minimization original text, when the native minimizer rewrote the output. */
  originalSpillPath?: string
  /** Stream counters carried for the truncation notice (OMP OutputSummary parity). */
  totalLines?: number
  totalBytes?: number
  outputLines?: number
  outputBytes?: number
  elidedLines?: number
  elidedBytes?: number
}

/** A `cmd &` child still running when its command ended. */
export interface BackgroundChild {
  /** Absent when the host would not take another job; the process runs on all the same. */
  jobId?: string
  command: string
  pid?: number
  /** Time it has left before it is stopped; absent when it may run on. */
  deadlineMs?: number
}

/** Foreground completion of one bash call. */
export interface BashForegroundOutput {
  kind: 'foreground'
  /** Process exit code; null when the run was interrupted before exit. */
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
  /** The user stopped it from its card. */
  stoppedByUser?: boolean
  /** The effective deadline in seconds (OMP `details.timeoutSeconds`); absent when disabled. */
  timeoutSeconds?: number
  /** The deadline the caller asked for, when clamping changed it (OMP `requestedTimeoutSeconds`). */
  requestedTimeoutSeconds?: number
  /** True when the deadline was disabled (`timeout: 0`, OMP `timeoutDisabled`). */
  timeoutDisabled?: boolean
  /** Wall-clock duration of the run. */
  wallTimeMs: number
  /** The shell's working directory after the command (persists across calls). */
  workingDir?: string
  /** Present when the native minimizer rewrote the output. */
  minimized?: MinimizedOutputInfo
  /** True when the rmSafe injection failed: `rm` deletes permanently. */
  rmSafeInjectionFailed?: boolean
  /** Children the command left running; absent when there are none. */
  backgroundJobs?: BackgroundChild[]
  /** Another command held the session's shell, and running on a copy of it left something behind there. */
  fork?: ShellForkOutcome
  output: CollectedOutput
}

/** Background acknowledgement: the call returned a managed job id. */
export interface BashBackgroundOutput {
  kind: 'background'
  jobId: string
  /**
   * What the command has printed so far, then the hand-off notice. Here and not
   * only in the rendered text, because a PTC program reads `output.text` of
   * whatever the call returned.
   */
  output: CollectedOutput
}
