/**
 * Registers the children a command left running (`cmd &`) with the host's
 * `ctx.jobs`, so the model can read and stop them like any other background job
 * and is told when they end.
 * @module @xiaoso/dsh-tool-plus/bash/child-jobs
 */

import type { JobId, JobOutcome, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { ShellJobExit } from '@oh-my-pi/pi-natives'
import { runtimeLogger } from '../shared/logger.ts'
import type { ShellJob } from './shell-jobs.ts'
import type { BackgroundChild } from './types.ts'

/** What a child's job is registered with. */
export interface ChildJobHost {
  jobs: { start(spec: JobSpec): JobId }
  /** Owner and output limit, the same as the command's own job has. */
  spec: Pick<JobSpec, 'owner' | 'outputLimitBytes'>
}

/** Register each child. One the host refuses keeps running and is reported without a job id. */
export function registerChildJobs(host: ChildJobHost, left: readonly ShellJob[]): BackgroundChild[] {
  return left.map((child) => {
    const described = { command: child.command, ...child.pid === undefined ? {} : { pid: child.pid } }
    try {
      return { jobId: host.jobs.start(childJobSpec(host, child)), ...described }
    } catch (error) {
      runtimeLogger().warn('bash: background child not registered as a job', { command: child.command, error: String(error) })
      child.release()
      return described
    }
  })
}

function childJobSpec(host: ChildJobHost, child: ShellJob): JobSpec {
  /** Set once the child ended: what is left to tell after its last output. */
  let epilogue: string | undefined
  return {
    ...host.spec,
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
    run: () => ({
      cancel: () => { child.cancel() },
      done: child.settled.then(({ exit, children }) => {
        const notice = childJobsNotice(registerChildJobs(host, children))
        epilogue = notice === undefined ? '' : `${notice}\n`
        return childOutcome(exit)
      }),
    }),
  }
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
  const lines = children.map(({ jobId, command, pid }) =>
    `- ${jobId === undefined ? 'no job id' : `job ${jobId}`} — ${shortCommand(command)}${pid === undefined ? '' : ` (pid ${pid})`}; no deadline`)
  return ['Still running:', ...lines, 'Results arrive as follow-ups. Killed at session end.'].join('\n')
}
