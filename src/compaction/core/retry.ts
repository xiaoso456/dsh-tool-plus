/*
 * Ported from oh-my-pi (packages/ai/src/oneshot-retry.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Send a request again after a failure that may pass. A checkpoint changes
 * nothing until it is committed, so repeating its requests is always safe.
 * @module @xiaoso/dsh-tool-plus/compaction/core/retry
 */

import { setTimeout as sleep } from 'node:timers/promises'

const FIRST_WAIT_MS = 500
/** The waits double up to here. Only a provider may ask for more. */
const LONGEST_BACKOFF_MS = 8_000
/** A provider that asks for more than this is better answered by the next method. */
const LONGEST_WAIT_MS = 30_000

export interface RetryOptions {
  /** How often to send it again after the first failure. */
  readonly retries: number
  /** Undefined when the same request would only fail again. */
  readonly mayPass: (error: unknown) => { readonly retryAfterMs: number | undefined } | undefined
  readonly onRetry: (error: unknown, retry: number, waitMs: number) => void
}

function backoffMs(retry: number): number {
  return Math.round(Math.min(FIRST_WAIT_MS * 2 ** (retry - 1), LONGEST_BACKOFF_MS) * (0.75 + Math.random() * 0.25))
}

export async function withRetry<T>(send: () => Promise<T>, { retries, mayPass, onRetry }: RetryOptions, signal: AbortSignal): Promise<T> {
  for (let retry = 1; ; retry += 1) {
    try {
      return await send()
    } catch (error) {
      const failure = retry > retries || signal.aborted ? undefined : mayPass(error)
      if (failure === undefined) throw error
      const { retryAfterMs = 0 } = failure
      if (retryAfterMs > LONGEST_WAIT_MS) throw error
      const waitMs = Math.max(retryAfterMs, backoffMs(retry))
      onRetry(error, retry, waitMs)
      await sleep(waitMs, undefined, { signal }).catch(() => { signal.throwIfAborted() })
    }
  }
}
