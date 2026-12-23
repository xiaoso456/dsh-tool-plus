/**
 * Wire contract of the read-only status endpoints: browsers, native addon, rmSafe.
 * @module @xiaoso/dsh-tool-plus/rpc/runtime-status
 */

/** Endpoint that probes the machine for usable browsers (probeBrowsers). */
export const BROWSER_DETECT_ENDPOINT = 'browser/detect'

/** Endpoint that reports the rmSafe injection status (query = ensure + verify). */
export const RM_SAFE_STATUS_ENDPOINT = 'rmSafe/status'

/** Endpoint that reports whether the native addon this install needs is present. */
export const NATIVE_STATUS_ENDPOINT = 'native/status'

/** native/status result: whether the official per-platform native package is installed and usable. */
export type NativeStatusValue =
  | {
    status: 'active'
    platformTag: string
    packageName: string
    version: string
    /** Absolute path of the installed `.node`. */
    binary: string
  }
  | {
    status: 'fallback'
    platformTag: string
    reason: 'platform-unsupported' | 'package-missing' | 'version-mismatch' | 'binary-missing'
  }

/** rmSafe/status result. */
export type RmSafeStatusValue =
  | { status: 'disabled' }
  | { status: 'failed'; reason: 'snapshot-unavailable' | 'cli-missing' | 'runtime-not-effective' }
  /** `verified`: a fresh shell confirmed it; otherwise the check itself could not finish. */
  | { status: 'injected'; verified: boolean }
