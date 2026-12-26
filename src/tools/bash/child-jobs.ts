/**
 * Registers the children a command left running (`cmd &`) with the host's
 * `ctx.jobs`, so the model can read and stop them like any other background job
 * and is told when they end.
 * @module @xiaoso/dsh-tool-plus/bash/child-jobs
 */

import type { JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { ShellJobExit } from '@oh-my-pi/pi-natives'
import { formatDuration } from '@oh-my-pi/pi-utils'
import { runtimeLogger } from '../shared/logger.ts'
import type { CallNotify, OutputNotifier } from './notify.ts'
import type { ShellJob } from './shell-jobs.ts'
import { timedOutText } from './timeout-meta.ts'
import type { BackgroundChild } from './types.ts'

/** What a child's job is registered with. */
export interface ChildJobHost {
  jobs: { start(spec: JobSpec): JobId }
  /** Owner and output limit, the same as the command's own job has. */
  spec: Pick<JobSpec, 'owner' | 'outputLimitBytes'>
  /** Output lines to report while a child runs. */
  notify?: CallNotify
}

/** The host plus what the command's run decided. Children of a child share all of it. */
export interface ChildLaunch extends ChildJobHost {
  /** When the command started; a child's time limit counts from here. */
  startedAt: number
  /** When a child still running is stopped; absent when it may run on. */
  deadlineAt?: number
}

/** Register each child. One the host refuses keeps running and is reported without a job id. */
export function registerChildJobs(launch: ChildLaunch, left: readonly ShellJob[]): BackgroundChild[] {
  return left.map((child) => {
    const supervised = supervise(launch, child)
    const described = {
      command: child.command,
      ...child.pid === undefined ? {} : { pid: child.pid },
      ...launch.deadlineAt === undefined ? {} : { deadlineMs: Math.max(0, launch.deadlineAt - Date.now()) },
    }
    try {
      return { jobId: launch.jobs.start(childJobSpec(launch, child, supervised)), ...described }
    } catch (error) {
      runtimeLogger().warn('bash: background child not registered as a job', { command: child.command, error: String(error) })
      if (launch.deadlineAt === undefined) child.release()
      else void supervised.ended.then(({ children }) => { child.release(); registerChildJobs(launch, children) })
      return described
    }
  })
}

/** A child held to its deadline, whether or not the host took it as a job. */
interface SupervisedChild {
  cancel(): void
  ended: Promise<{ outcome: JobOutcome; children: readonly ShellJob[] }>
}

function supervise({ startedAt, deadlineAt }: ChildLaunch, child: ShellJob): SupervisedChild {
  let cancelled = false
  let timedOut = false
  const timer = deadlineAt === undefined
    ? undefined
    : setTimeout(() => { timedOut = child.cancel() }, Math.max(0, deadlineAt - Date.now())).unref()
  return {
    cancel: () => {
      cancelled = true
      child.cancel()
    },
    ended: child.settled.then(({ exit, children }) => {
      clearTimeout(timer)
      const outcome = timedOut
        ? { status: 'failed' as const, detail: timedOutText({ timeoutSeconds: Math.round((deadlineAt! - startedAt) / 1_000) }) }
        : childOutcome(exit)
      if (!cancelled && !timedOut) return { outcome, children }
      // Its own children were stopped with it.
      for (const grandchild of children) {
        grandchild.cancel()
        grandchild.release()
      }
      return { outcome, children: [] }
    }),
  }
}

function childJobSpec(launch: ChildLaunch, child: ShellJob, supervised: SupervisedChild): JobSpec {
  /** Set once the child ended: what is left to tell after its last output. */
  let epilogue: string | undefined
  return {
    ...launch.spec,
    kind: 'bash',
    label: child.command,
    output: [{
      read(offset) {
        const output = child.read(offset)
        if (epilogue === undefined) return output
        // The registry reads once more after the child ended; nothing follows, so its buffers can go.
        child.release()
        return { ...output, text: output.text + epilogue }
      },
    }],
    run: ({ id }) => {
      const notifier = launch.notify?.watch({ id, command: child.command })
      if (notifier !== undefined) reportLines(child, notifier)
      return {
        cancel: () => {
          notifier?.close()
          supervised.cancel()
        },
        done: supervised.ended.then(({ outcome, children }) => {
          notifier?.close()
          const notice = childJobsNotice(registerChildJobs(launch, children))
          epilogue = notice === undefined ? '' : `${notice}\n`
          return outcome
        }),
      }
    },
  }
}

function reportLines(child: ShellJob, notifier: OutputNotifier): void {
  child.watchLines((lines) => {
    notifier.matchLines(lines)
    return !notifier.done
  })
}

function childOutcome(exit: ShellJobExit): JobOutcome {
  switch (exit.kind) {
    case 'exited': return { status: 'completed', detail: `exit code: ${exit.status ?? 'unknown'}` }
    case 'cancelled': return { status: 'killed', detail: 'cancelled' }
    case 'signaled': return { status: 'failed', detail: `killed by ${exit.signal ?? `signal (status ${exit.status})`}` }
    case 'lost': return { status: 'failed', detail: 'lost: the shell ended' }
  }
}

/** A command can be a whole script; its first line is enough to tell it from the others. */
const LABEL_CHARS = 80

function shortCommand(command: string): string {
  const [first = '', ...rest] = command.trim().split('\n')
  return first.length > LABEL_CHARS || rest.length > 0 ? `${first.slice(0, LABEL_CHARS)}…` : first
}

/** What the model is told about them (OMP `bash-promoted.md`), or nothing when there are none. */
export function childJobsNotice(children: readonly BackgroundChild[]): string | undefined {
  if (children.length === 0) return undefined
  const lines = children.map(({ jobId, command, pid, deadlineMs }) =>
    `- ${jobId === undefined ? 'no job id' : `job ${jobId}`} — ${shortCommand(command)}${pid === undefined ? '' : ` (pid ${pid})`}; `
    + (deadlineMs === undefined ? 'no deadline' : `deadline in ${formatDuration(deadlineMs)}`))
  return ['Still running:', ...lines, 'Results arrive as follow-ups. Killed at session end.'].join('\n')
}
