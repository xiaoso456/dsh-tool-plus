/**
 * Wire contract of the read-only status endpoints: browsers, native components, rmSafe.
 * @module @xiaoso/dsh-tool-plus/rpc/runtime-status
 */

/** Endpoint that probes the machine for usable browsers (probeBrowsers). */
export const BROWSER_DETECT_ENDPOINT = 'browser/detect'

/** Endpoint that reports the rmSafe injection status (query = ensure + verify). */
export const RM_SAFE_STATUS_ENDPOINT = 'rmSafe/status'

/** Endpoint that reports whether the native packages this install needs are present. */
export const NATIVE_STATUS_ENDPOINT = 'native/status'

/** Whether the official per-platform native package is installed and usable. */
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

/** Whether the package that keeps console windows from flashing on Windows did its work. */
export type HiddenConsoleStatusValue =
  | { status: 'active'; version: string }
  /** Another system than Windows. */
  | { status: 'not-needed' }
  /** `not-loaded`: the package is there now, but was not usable when the plugin started. */
  | { status: 'failed'; reason: 'package-missing' | 'not-loaded' | 'alloc-failed' }

/** Whether shells get the commands that systems often lack (`dsh-cmds`). */
export type BundledCommandsStatusValue =
  /** `version` is `local` for a program that is not the package's own, such as a build in a checkout. */
  | { status: 'active'; version: string }
  /** `not-loaded`: the package is complete now, but was not when the first shell needed it. */
  | { status: 'failed'; reason: 'package-missing' | 'binary-missing' | 'not-loaded' }

/** native/status result. */
export interface NativeComponentsValue {
  engine: NativeStatusValue
  bundledCommands: BundledCommandsStatusValue
  hiddenConsole: HiddenConsoleStatusValue
}

/** rmSafe/status result. */
export type RmSafeStatusValue =
  | { status: 'disabled' }
  | { status: 'failed'; reason: 'snapshot-unavailable' | 'cli-missing' | 'runtime-not-effective' }
  /** `verified`: a fresh shell confirmed it; otherwise the check itself could not finish. */
  | { status: 'injected'; verified: boolean }
