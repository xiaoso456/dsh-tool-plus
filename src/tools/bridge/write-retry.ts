/**
 * Retry a file write while another process briefly holds the target.
 *
 * Node reports that as EBUSY (Windows ERROR_SHARING_VIOLATION and
 * ERROR_LOCK_VIOLATION). Every attempt writes the whole content, so trying
 * again is safe. EPERM and EACCES are usually real permission problems and are
 * not retried, except from a rename on Windows: moving a file over one that is
 * open fails with EPERM there, and leaves both as they were.
 * A successful write pays nothing: the error is only looked at after a failure.
 * @module @xiaoso/dsh-tool-plus/bridge
 */

/** Backoff between retries, in milliseconds; later attempts double and cap at 1s. */
const DEFAULT_BACKOFF_MS = [50, 150, 400] as const

/** Walk error and its cause chain without looping on cycles. */
function* causeChain(error: unknown): Generator<unknown> {
  const seen = new Set<unknown>()
  let current = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    yield current
    current = (current as { cause?: unknown }).cause
  }
}

/** Whether the write failed because the file is in use. */
function isFileInUse(error: unknown): boolean {
  for (const link of causeChain(error)) {
    const { code, syscall } = link as NodeJS.ErrnoException
    if (code === 'EBUSY') return true
    if (process.platform === 'win32' && syscall === 'rename' && (code === 'EPERM' || code === 'EACCES')) return true
  }
  return false
}

/** Delay before retry number attempt (0-based). */
function backoffFor(attempt: number): number {
  if (attempt < DEFAULT_BACKOFF_MS.length) return DEFAULT_BACKOFF_MS[attempt] ?? 0
  const last = DEFAULT_BACKOFF_MS[DEFAULT_BACKOFF_MS.length - 1] ?? 0
  return Math.min(last * 2 ** (attempt - DEFAULT_BACKOFF_MS.length + 1), 1000)
}

type SleepFn = (ms: number, signal?: AbortSignal) => Promise<void>

interface WriteRetryOptions {
  /** Number of retries after the first attempt (0 disables retry). */
  retries: number
  signal?: AbortSignal
  /** Test seam; defaults to an abortable timer. */
  sleep?: SleepFn
}

/**
 * Run write, and again while the file is in use.
 * The original error is always rethrown after the last attempt or an abort.
 */
export async function writeWithRetry(write: () => Promise<void>, options: WriteRetryOptions): Promise<void> {
  const { retries } = options
  const sleep = options.sleep ?? abortableSleep
  for (let attempt = 0; ; attempt++) {
    try {
      await write()
      return
    } catch (error) {
      if (attempt >= retries) throw error
      if (options.signal?.aborted) throw error
      if (!isFileInUse(error)) throw error
      await sleep(backoffFor(attempt), options.signal)
      if (options.signal?.aborted) throw error
    }
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(finish, ms)
    const onAbort = (): void => finish()
    function finish(): void {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
