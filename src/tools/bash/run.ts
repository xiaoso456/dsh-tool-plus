/**
 * One bash run in the plugin's terms. The foreground path and background jobs
 * differ only in which shell they use, who may cancel it, and who listens to
 * the stream. What the executor is asked for, and how its answer becomes the
 * tool's value, is decided here once for both.
 * @module @xiaoso/dsh-tool-plus/bash/run
 */
import type { Shell } from '@oh-my-pi/pi-natives'
import type { RuntimeConfig } from '../../config/settings.ts'
import { executeBash } from './bash-executor.ts'
import { registerChildJobs, type ChildJobHost } from './child-jobs.ts'
import { allocateSpillFile, saveOriginalText } from './spill.ts'
import { timeoutDetails, type Deadline } from './timeout-meta.ts'
import type { BashForegroundOutput } from './types.ts'

/** What a shell is built with; two shells built with equal options are interchangeable. */
export function shellOptions(config: RuntimeConfig) {
  return {
    minimizerEnabled: config.minimizerEnabled,
    snapshotEnabled: config.snapshotEnabled,
    initScriptEnabled: config.bashInitEnabled,
    rmSafe: config.rmSafe,
    nonInteractiveEnv: config.nonInteractiveEnv,
  }
}

export interface BashRun {
  command: string
  cwd: string
  deadline: Deadline
  /** Command-scoped environment. */
  env: Record<string, string>
  config: RuntimeConfig
  /** Runs sharing a key share one persistent shell; an `:async:` key gets its own. */
  sessionKey: string
  signal: AbortSignal
  onChunk?: (chunk: string) => void
  /** A shell leased from the warm pool, for `:async:` keys only. */
  warmShell?: Shell
  /** Where `cmd &` children go that outlive the command; without it they run on unseen. */
  childJobs?: ChildJobHost
}

/** Run a command to its end. Interruptions are reported in the value, not thrown. */
export async function runBash(run: BashRun): Promise<BashForegroundOutput> {
  const { config, deadline } = run
  const startedAt = performance.now()
  const launchedAt = Date.now()
  const result = await executeBash(run.command, {
    ...shellOptions(config),
    cwd: run.cwd,
    timeout: deadline.effectiveMs,
    sessionKey: run.sessionKey,
    env: run.env,
    signal: run.signal,
    useShellCommandWrapper: config.useShellCommandWrapper,
    spillThreshold: config.outputSinkTailBytes,
    headBytes: config.outputSinkHeadBytes,
    artifactPath: allocateSpillFile(),
    onMinimizedSave: saveOriginalText,
    ...run.onChunk !== undefined ? { onChunk: run.onChunk } : {},
    ...run.warmShell !== undefined ? { warmShell: run.warmShell } : {},
    observeJobs: run.childJobs !== undefined,
  })
  const backgroundJobs = run.childJobs === undefined ? [] : registerChildJobs({
    ...run.childJobs,
    startedAt: launchedAt,
    ...deadline.childrenMs === undefined ? {} : { deadlineAt: launchedAt + deadline.childrenMs },
  }, result.jobs ?? [])
  const timedOut = result.timedOut === true
  return {
    kind: 'foreground',
    exitCode: result.exitCode ?? null,
    timedOut,
    aborted: result.cancelled && !timedOut,
    ...timeoutDetails(deadline),
    wallTimeMs: performance.now() - startedAt,
    ...result.workingDir !== undefined ? { workingDir: result.workingDir } : {},
    ...result.minimized !== undefined ? { minimized: result.minimized } : {},
    ...result.rmSafeInjectionFailed === true ? { rmSafeInjectionFailed: true } : {},
    ...backgroundJobs.length > 0 ? { backgroundJobs } : {},
    output: {
      text: result.output,
      truncated: result.truncated,
      ...result.spillPath !== undefined ? { spillPath: result.spillPath } : {},
      ...result.originalOutputPath !== undefined ? { originalSpillPath: result.originalOutputPath } : {},
      totalLines: result.totalLines,
      totalBytes: result.totalBytes,
      outputLines: result.outputLines,
      outputBytes: result.outputBytes,
      ...result.elidedLines !== undefined ? { elidedLines: result.elidedLines } : {},
      ...result.elidedBytes !== undefined ? { elidedBytes: result.elidedBytes } : {},
    },
  }
}
