/**
 * The deadline of one bash run and how it is worded for the model. The config
 * and the executor count milliseconds; the tool surface counts seconds, states
 * the *effective* deadline, and names the requested one only when clamping
 * changed it (OMP `BashToolDetails`).
 * @module
 */
import type { BashForegroundOutput } from './types.ts'

/** Below this the shell could not even start; matches the executor's own floor. */
const MIN_TIMEOUT_MS = 1_000

/** A run's deadline in milliseconds; 0 means none. */
export interface Deadline {
  requestedMs: number
  effectiveMs: number
}

/**
 * @param timeoutSeconds - the tool's `timeout`; omitted means the configured default, 0 means none.
 */
export function resolveDeadline(
  timeoutSeconds: number | undefined,
  limits: { defaultTimeoutMs: number; maxTimeoutMs: number },
): Deadline {
  // Only a literal 0 disables the deadline: a tiny value must not round down to it.
  const requestedMs = timeoutSeconds === undefined ? limits.defaultTimeoutMs
    : timeoutSeconds === 0 ? 0 : Math.max(1, Math.round(timeoutSeconds * 1_000))
  if (requestedMs === 0) return { requestedMs, effectiveMs: 0 }
  return { requestedMs, effectiveMs: Math.max(MIN_TIMEOUT_MS, Math.min(requestedMs, limits.maxTimeoutMs)) }
}

/** The deadline facts a settled result carries. */
export type TimeoutDetails = Pick<BashForegroundOutput, 'timeoutSeconds' | 'requestedTimeoutSeconds' | 'timeoutDisabled'>

export function timeoutDetails({ requestedMs, effectiveMs }: Deadline): TimeoutDetails {
  if (effectiveMs === 0) return { timeoutDisabled: true }
  return {
    timeoutSeconds: effectiveMs / 1_000,
    ...requestedMs !== effectiveMs ? { requestedTimeoutSeconds: requestedMs / 1_000 } : {},
  }
}

/** The notice for a clamped deadline, or nothing when the caller got what it asked for. */
export function clampNotice({ timeoutSeconds, requestedTimeoutSeconds }: TimeoutDetails): string | undefined {
  if (requestedTimeoutSeconds === undefined) return undefined
  return `[Timeout clamped to ${timeoutSeconds}s (requested ${requestedTimeoutSeconds}s).]`
}

/** What killed a run that hit its deadline. */
export function timedOutText({ timeoutSeconds }: TimeoutDetails): string {
  return timeoutSeconds === undefined ? 'Command timed out' : `Command timed out after ${timeoutSeconds} seconds`
}
