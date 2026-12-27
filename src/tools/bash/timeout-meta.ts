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

/** A timer set for longer fires at once; leaves room for the executor's grace period. */
const MAX_TIMER_MS = 2_147_400_000

/** A run's deadline in milliseconds. */
export interface Deadline {
  /** What the caller asked for, 0 being none; absent when it left that to the configured default. */
  requestedMs?: number
  /** What the command gets; 0 means none. */
  effectiveMs: number
  /** What the children it leaves running get, counted from the command's start; absent means none. */
  childrenMs?: number
}

/** Limits from the settings page, in milliseconds; 0 is none. */
export interface TimeoutLimits {
  defaultTimeoutMs: number
  maxTimeoutMs: number
}

const bounded = (ms: number): number => Math.max(MIN_TIMEOUT_MS, Math.min(ms, MAX_TIMER_MS))

/** The longest any command may run, or undefined when nothing limits it. */
export function hardLimitMs({ maxTimeoutMs }: Pick<TimeoutLimits, 'maxTimeoutMs'>): number | undefined {
  return maxTimeoutMs > 0 ? bounded(maxTimeoutMs) : undefined
}

/**
 * A configured hard limit (`maxTimeoutMs` above 0) holds for everything: an omitted `timeout`, `0`,
 * and children. Without one, `0` removes the deadline and children only have the `timeout` the call
 * asked for (OMP `tools.maxTimeout`, `shell-job-controller.ts`). Unlike upstream, no limit means just
 * that: its fixed ceiling of one hour is left out, because the settings page could not show it.
 * @param timeoutSeconds - the tool's `timeout`; omitted means the configured default, 0 means none.
 */
export function resolveDeadline(timeoutSeconds: number | undefined, limits: TimeoutLimits): Deadline {
  // Only a literal 0 disables the deadline: a tiny value must not round down to it.
  const requestedMs = timeoutSeconds === undefined ? undefined
    : timeoutSeconds === 0 ? 0 : Math.max(1, Math.round(timeoutSeconds * 1_000))
  const limitMs = hardLimitMs(limits)
  const wantedMs = requestedMs ?? limits.defaultTimeoutMs
  const effectiveMs = wantedMs === 0
    ? limitMs ?? 0
    : Math.min(bounded(wantedMs), limitMs ?? Infinity)
  const childrenMs = requestedMs === undefined || requestedMs === 0 ? limitMs : effectiveMs
  return {
    effectiveMs,
    ...requestedMs === undefined ? {} : { requestedMs },
    ...childrenMs === undefined ? {} : { childrenMs },
  }
}

/**
 * How long a call waits for its command before letting it run on in the background.
 * @param thresholdMs - the configured threshold; 0 means it is never let go of by itself.
 */
export function foregroundWindowMs(thresholdMs: number, { effectiveMs }: Deadline): number {
  if (thresholdMs <= 0) return MAX_TIMER_MS
  return Math.max(1, effectiveMs === 0 ? thresholdMs : Math.min(thresholdMs, effectiveMs - 1_000))
}

/** The deadline facts a settled result carries. */
export type TimeoutDetails = Pick<BashForegroundOutput, 'timeoutSeconds' | 'requestedTimeoutSeconds' | 'timeoutDisabled'>

export function timeoutDetails({ requestedMs, effectiveMs }: Deadline): TimeoutDetails {
  if (effectiveMs === 0) return { timeoutDisabled: true }
  return {
    timeoutSeconds: effectiveMs / 1_000,
    ...requestedMs !== undefined && requestedMs !== effectiveMs ? { requestedTimeoutSeconds: requestedMs / 1_000 } : {},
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
