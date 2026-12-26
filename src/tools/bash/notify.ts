/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Mid-run reports of a background job's output: the lines matching the `notify`
 * regex of the call that started it (OMP `async/notify.ts`).
 *
 * Matching lines that arrive close together form one {@link NotifyBatch}. A call
 * whose jobs match too often loses its notices, not its jobs: once the allowance
 * of {@link NOTIFY_BURST} batches is spent, one last batch marked `stopped` goes
 * out. Knows nothing of the host; `notify-messages.ts` delivers the batches.
 * @module @xiaoso/dsh-tool-plus/bash/notify
 */
import { LineMatcher } from '@oh-my-pi/pi-natives'
import { sanitizeText, truncate } from '@oh-my-pi/pi-utils'

/** Matching lines arriving within this long of a batch's first one join it. */
const NOTIFY_BATCH_MS = 200
/** Lines one notice reports; further matches are only counted. */
export const NOTIFY_MAX_LINES = 50
/** Characters kept of one reported line. */
const NOTIFY_MAX_LINE_CHARS = 400
/** Batches one call may send in quick succession before its notices stop. */
export const NOTIFY_BURST = 30
/** How long it takes one batch of a refilling allowance to come back. */
const NOTIFY_REFILL_MS = 20_000
/** Characters of a line that are matched at all (OMP `MAX_LINE_CHARS`). */
const MAX_LINE_CHARS = 4_096

/** The matching lines of one batching window. */
export interface NotifyBatch {
  /** Matching lines, oldest first, each cut to a bounded length. */
  lines: string[]
  /** Matching lines of the window left out of `lines`. */
  omitted: number
  /** The jobs matched too often: this batch is the last. */
  stopped: boolean
}

/** A job whose output is reported on. */
export interface NotifySource {
  id: string
  command: string
  /** Source of the regex. */
  pattern: string
}

/** Where one job's batches go. */
export interface NotifyChannel {
  send(batch: NotifyBatch): void
  /** The job has ended; nothing more will be sent. */
  closed(): void
}

/** Shared by everything one call started. Without `refill` the burst is all it ever gets. */
class NotifyAllowance {
  #remaining = NOTIFY_BURST
  #refilledAt = Date.now()
  readonly #refill: boolean

  constructor(refill: boolean) {
    this.#refill = refill
  }

  get stopped(): boolean {
    return this.#remaining === 0
  }

  spend(): void {
    const refill = this.#refill ? Math.floor((Date.now() - this.#refilledAt) / NOTIFY_REFILL_MS) : 0
    if (refill > 0) {
      this.#remaining = Math.min(NOTIFY_BURST, this.#remaining + refill)
      this.#refilledAt += refill * NOTIFY_REFILL_MS
    }
    this.#remaining--
  }
}

/** Matches one job's lines and sends them on in batches. */
export class OutputNotifier {
  readonly #matcher: LineMatcher
  readonly #allowance: NotifyAllowance
  readonly #channel: NotifyChannel
  /** Matches of the open batching window. */
  #lines: string[] = []
  #omitted = 0
  #timer: NodeJS.Timeout | undefined
  #closed = false

  constructor(matcher: LineMatcher, allowance: NotifyAllowance, channel: NotifyChannel) {
    this.#matcher = matcher
    this.#allowance = allowance
    this.#channel = channel
  }

  /** No further line can be reported. */
  get done(): boolean {
    return this.#closed || this.#allowance.stopped
  }

  /** Match complete lines; blank ones never count. */
  matchLines(lines: readonly string[]): void {
    if (this.done || lines.length === 0) return
    for (const index of this.#matcher.matchLines(lines.join('\n')).lines) {
      const line = lines[index]!
      if (line.trim().length === 0) continue
      if (this.#lines.length < NOTIFY_MAX_LINES) this.#lines.push(truncate(line, NOTIFY_MAX_LINE_CHARS))
      else this.#omitted += 1
    }
    if (this.#lines.length > 0) this.#timer ??= setTimeout(() => { this.#flush() }, NOTIFY_BATCH_MS).unref()
  }

  /** The job ended or was stopped. Matches not sent yet are dropped: its result carries its last output. */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    clearTimeout(this.#timer)
    this.#channel.closed()
  }

  #flush(): void {
    this.#timer = undefined
    const lines = this.#lines.splice(0)
    const omitted = this.#omitted
    this.#omitted = 0
    if (this.done) return
    this.#allowance.spend()
    this.#channel.send({ lines, omitted, stopped: this.#allowance.stopped })
  }
}

/** The `notify` of one call: its regex, and one allowance for the command and every child it leaves. */
export class CallNotify {
  readonly pattern: string
  readonly #matcher: LineMatcher
  readonly #allowance: NotifyAllowance
  readonly #open: (source: NotifySource) => NotifyChannel

  /**
   * @param pattern - regex in the syntax `grep` takes.
   * @param finite - whether the command has a deadline. One without would otherwise report for as long as it runs.
   * @throws when the regex does not compile.
   */
  constructor(pattern: string, finite: boolean, open: (source: NotifySource) => NotifyChannel) {
    this.pattern = pattern
    this.#matcher = compile(pattern)
    this.#allowance = new NotifyAllowance(finite)
    this.#open = open
  }

  watch(job: Omit<NotifySource, 'pattern'>): OutputNotifier {
    return new OutputNotifier(this.#matcher, this.#allowance, this.#open({ ...job, pattern: this.pattern }))
  }
}

function compile(pattern: string): LineMatcher {
  try {
    return new LineMatcher([pattern])
  } catch (error) {
    // The matcher names the failing pattern's index; there is only one here.
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid notify regex: ${message.replace(/^pattern 0: /, '')}`)
  }
}

/** Cuts a stream of chunks into clean lines, keeping an unfinished one for the next chunk (OMP `SourceLineReader`). */
export class LineSplitter {
  #partial = ''

  /** The lines this chunk completed. */
  push(chunk: string): string[] {
    const lines = (this.#partial + chunk).replace(/\r\n?/g, '\n').split('\n')
    this.#partial = lines.pop()!.slice(0, MAX_LINE_CHARS * 2)
    return lines.map(line => sanitizeText(line).slice(0, MAX_LINE_CHARS))
  }
}
