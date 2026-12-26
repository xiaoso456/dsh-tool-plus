/**
 * The `cmd &` children a run leaves behind, as the native shell tracks them:
 * what they print, how they end, and how to stop them. Without this their later
 * output has no reader and is lost.
 *
 * Knows the engine only; `child-jobs.ts` turns them into the host's jobs.
 * @module @xiaoso/dsh-tool-plus/bash/shell-jobs
 */

import { StringDecoder } from 'node:string_decoder'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Shell, ShellJobEvent, ShellJobExit, ShellJobInfo } from '@oh-my-pi/pi-natives'
import { sanitizeText } from '@oh-my-pi/pi-utils'
import { runtimeLogger } from '../shared/logger.ts'

/** Stream number of a child's own stdout and stderr. */
const OWN_OUTPUT = 0

/**
 * How long after its exit a child's last output is waited for. It takes a few
 * milliseconds; only a detached program that kept the child's stdout open uses it up.
 */
const LAST_OUTPUT_MS = 1_000
const LAST_OUTPUT_POLL_MS = 10

/** How a child ended, and the children it left running itself. */
export interface ShellJobSettlement {
  exit: ShellJobExit
  children: ShellJob[]
}

export interface ShellJobOutput {
  text: string
  nextOffset: number
  /** Bytes before `text` were dropped before anyone read them. */
  lossy: boolean
}

/** One child that outlived the run that started it. Holding it keeps its shell, and so the process, alive. */
export interface ShellJob {
  readonly command: string
  readonly pid: number | undefined
  readonly settled: Promise<ShellJobSettlement>
  /** Everything it printed from `offset` on. Offsets must be passed back as they were returned. */
  read(offset: number): ShellJobOutput
  /** Get every line it completes from now on, until `deliver` returns false or the job is released. */
  watchLines(deliver: (lines: readonly string[]) => boolean): void
  /** Ask the whole process tree to stop; false when it had ended already. */
  cancel(): boolean
  /** Stop tracking it. A live one keeps running. */
  release(): void
}

/** Settle events of one shell, matched with whoever waits for them. */
interface Observer {
  waiting: Map<number, (event: ShellJobEvent) => void>
  /** A child can end before the run's own result names it. */
  early: Map<number, ShellJobEvent>
  /** Told how many lines a watched child has completed. */
  watching: Map<number, (completed: number) => void>
}

const observers = new WeakMap<Shell, Observer>()

/** Listen for the children of `shell`. Call before a run that sets `observeJobs`. */
export function observeShellJobs(shell: Shell): void {
  if (observers.has(shell)) return
  const observer: Observer = { waiting: new Map(), early: new Map(), watching: new Map() }
  observers.set(shell, observer)
  // The callback must not hold the shell: dropping the last reference to one is what ends its processes.
  shell.onJobEvent((error, event) => {
    if (error !== null) {
      runtimeLogger().warn('shell job event failed', { error: error.message })
      return
    }
    if (event.kind === 'output') {
      if (event.stream === OWN_OUTPUT && event.lines !== undefined) observer.watching.get(event.token)?.(event.lines)
      return
    }
    const deliver = observer.waiting.get(event.token)
    if (deliver === undefined) observer.early.set(event.token, event)
    else deliver(event)
  })
}

/** The children a finished run reported as still running. Whatever ended during the run is forgotten. */
export function leftShellJobs(shell: Shell, infos: readonly ShellJobInfo[]): ShellJob[] {
  const observer = observers.get(shell)
  if (observer === undefined) return []
  const left = infos.map(info => trackShellJob(shell, observer, info))
  for (const token of observer.early.keys()) shell.releaseJob(token)
  observer.early.clear()
  return left
}

/** The engine can report the exit before the end of the output has reached the stream: wait until that closes. */
async function lastOutput(shell: Shell, token: number): Promise<void> {
  const deadline = Date.now() + LAST_OUTPUT_MS
  // The end of the stream is known without copying what it holds.
  while (shell.jobStreams(token)?.list().find(({ id }) => id === OWN_OUTPUT)?.open === true && Date.now() < deadline) {
    await sleep(LAST_OUTPUT_POLL_MS)
  }
}

/** Lines fetched from the engine at a time. */
const LINES_PER_READ = 128

/** Announce lines by number and read them in order; a line is complete before the engine counts it. */
function watchLines(shell: Shell, observer: Observer, token: number, deliver: (lines: readonly string[]) => boolean): void {
  let next = (shell.jobStreams(token)?.list().find(({ id }) => id === OWN_OUTPUT)?.lines ?? 0) + 1
  let completed = 0
  let reading = false
  const stop = (): void => {
    observer.watching.delete(token)
    shell.watchJobOutput(token, false)
  }
  const read = async (): Promise<void> => {
    if (reading) return
    reading = true
    try {
      while (next <= completed && observer.watching.has(token)) {
        const page = await shell.jobStreams(token)?.readLines(OWN_OUTPUT, { from: next, max: LINES_PER_READ })
        if (page === null || page === undefined || page.lines.length === 0) return
        next = page.from + page.lines.length
        // A progress bar redraws its line; the last state is what a terminal would show.
        const lines = page.lines.map(line => sanitizeText(line.replace(/\r$/, '').replace(/^.*\r/s, '')))
        if (page.binary || !deliver(lines)) stop()
      }
    } catch (error) {
      runtimeLogger().warn('bash: reading lines of a background child failed', { error: String(error) })
    } finally {
      reading = false
    }
  }
  observer.watching.set(token, (lines) => {
    completed = Math.max(completed, lines)
    void read()
  })
  shell.watchJobOutput(token, true)
}

function trackShellJob(shell: Shell, observer: Observer, { token, command, pid }: ShellJobInfo): ShellJob {
  const settled = new Promise<ShellJobSettlement>((resolve) => {
    const settle = ({ exit, children }: ShellJobEvent): void => {
      observer.waiting.delete(token)
      const settlement: ShellJobSettlement = {
        exit: exit ?? shell.jobExit(token) ?? { kind: 'lost', endedAt: Date.now() },
        children: (children ?? []).map(child => trackShellJob(shell, observer, child)),
      }
      void lastOutput(shell, token).then(() => { resolve(settlement) })
    }
    const early = observer.early.get(token)
    observer.early.delete(token)
    if (early === undefined) observer.waiting.set(token, settle)
    else settle(early)
  })

  // A read may end in the middle of a character; the rest comes with the next one.
  const decoder = new StringDecoder('utf8')
  return {
    command,
    pid,
    settled,
    read(offset) {
      const chunk = shell.jobStreams(token)?.read(OWN_OUTPUT, offset)
      if (chunk === null || chunk === undefined) return { text: '', nextOffset: offset, lossy: false }
      const text = decoder.write(chunk.data) + (chunk.open ? '' : decoder.end())
      return { text: sanitizeText(text), nextOffset: chunk.end, lossy: chunk.start > offset }
    },
    watchLines: (deliver) => { watchLines(shell, observer, token, deliver) },
    cancel: () => shell.cancelJob(token),
    release: () => {
      observer.waiting.delete(token)
      observer.watching.delete(token)
      shell.releaseJob(token)
    },
  }
}
