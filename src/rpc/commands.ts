/**
 * Wire contract of the command panel endpoints (`command/*`).
 * @module @xiaoso/dsh-tool-plus/rpc/commands
 */

/**
 * Whether a command of this name can be pointed elsewhere. The name goes into shell
 * code as it stands, so it takes only what needs no quotes, plus the `[` builtin.
 */
export function isCommandName(name: string): boolean {
  return /^(?:\[|[A-Za-z0-9_][A-Za-z0-9_.-]*)$/.test(name)
}

/** Endpoint that lists every command the shell can resolve right now. */
export const COMMAND_LIST_ENDPOINT = 'command/list'

/** Endpoint that runs a command or short shell pipeline in a read-only debug shell. */
export const COMMAND_DEBUG_ENDPOINT = 'command/debug'

/** Endpoint that inspects the live omp-shell PATH, overrides, and init status. */
export const COMMAND_ENV_ENDPOINT = 'command/env'

/** Endpoint that writes one per-command override. */
export const COMMAND_APPLY_ENDPOINT = 'command/apply'

/** Endpoint that lists one directory on the host, for the path picker. */
export const COMMAND_BROWSE_ENDPOINT = 'command/browse'

/**
 * command/browse request.
 *
 * `dir` absent or empty means the host picks (the user's home directory).
 * `showAll` widens the file filter from executables to every file; folders are
 * always listed either way.
 */
export interface CommandBrowsePayload {
  dir?: string
  showAll?: boolean
}

/** One row of the picker: only what the list draws. */
export interface CommandBrowseEntry {
  name: string
  /** Absolute path, forward slashes (same shape the panel's placeholders use). */
  path: string
  kind: 'dir' | 'file'
  /** Bytes for files; null for folders and for entries we could not stat. */
  size: number | null
}

/** command/browse result: one level, never a recursive walk. */
export interface CommandBrowseValue {
  /** The directory these rows belong to. */
  dir: string
  /** Directory above `dir`; null at a volume root. */
  parent: string | null
  entries: CommandBrowseEntry[]
  /** True when the directory held more entries than the host sends at once. */
  truncated: boolean
}

/** Where one row comes from without the user's choice; `custom` exists only because of one. */
export type CommandOriginValue = 'new' | 'omp' | 'bash' | 'sys' | 'fn' | 'custom'

/** What wins for one name right now. */
export type CommandActiveValue = 'builtin' | 'system' | 'function' | 'custom' | 'path'

/** One row of the command panel. */
export interface CommandEntryValue {
  name: string
  origin: CommandOriginValue
  active: CommandActiveValue
  /** System executable of the same name, when one exists. */
  systemPath?: string
  /** Absolute path of the user executable for a custom choice. */
  customPath?: string
}

/** command/list result. */
export interface CommandListValue {
  entries: CommandEntryValue[]
  counts: { builtin: number; system: number; function: number; custom: number; total: number }
  /** How long the scan itself took (ms), shown next to the refresh button. */
  scanMs: number
}

/** One execution result from command/debug. */
export interface CommandDebugRunResult {
  output: string
  exitCode: number | null
  durationMs: number
  truncated: boolean
  timedOut: boolean
}

/** command/debug request: a command line as typed, pipes and all. */
export interface CommandDebugPayload {
  script: string
  /** Run the line a second time with `name` answered by the program at `path`. */
  compareWith?: { name: string; path: string }
}

/** command/debug result. */
export interface CommandDebugValue {
  primary: CommandDebugRunResult
  systemCompare?: CommandDebugRunResult
}

/** command/env result: live shell PATH, active overrides, and init/env flags. */
export interface CommandEnvValue {
  pathEntries: string[]
  overrides: Array<{ name: string; mode: 'builtin' | 'system' | 'custom'; path?: string }>
  initScriptEnabled: boolean
  initScriptPath?: string
  initScriptExists: boolean
  disabledOmpFlags: Array<{ key: string; value: string }>
}

/** command/apply request: one of the three sources, or back to default. */
export interface CommandApplyPayload {
  name: string
  mode: 'builtin' | 'system' | 'custom'
  /** Absolute path of the user executable (custom only). */
  path?: string
  /** Fixed leading arguments (custom only). */
  args?: string[]
}

/** command/apply result. */
export interface CommandApplyValue {
  ok: boolean
  /** Why the write was refused (missing file, bad path). */
  message?: string
  /**
   * Whether the request actually changed anything. A no-op (restoring the
   * default of a command that never had an override) answers `false` and
   * writes nothing, so the panel can skip the rescan and the refresh.
   */
  changed?: boolean
}
