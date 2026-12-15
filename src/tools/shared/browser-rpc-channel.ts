/**
 * Shared RPC channel constants for the browser-detection round trip between
 * the settings panel (client half) and the host. Both halves import this
 * module so the channel/endpoint never drift.
 *
 * The channel rides the official `@deepseek-ai/dsh-client-connection` wire
 * contract (host serves it as a `webServer` prefix route with `auth:
 * 'required'` plus an owner-only check; the client calls via
 * `createWebConnectionRpc().call`). Channel names must match
 * `/^\/[A-Za-z0-9._~-]+$/` and `/api` is reserved — `/tool-plus` is ours.
 * @module @xiaoso/dsh-tool-plus/browser-rpc-channel
 */

/** Logical RPC channel registered by the host half of this plugin. */
export const TOOL_PLUS_RPC_CHANNEL = '/tool-plus'

/** Endpoint that probes the machine for usable browsers (probeBrowsers). */
export const BROWSER_DETECT_ENDPOINT = 'browser/detect'

/** Endpoint that reports the rmSafe injection status (query = ensure + verify). */
export const RM_SAFE_STATUS_ENDPOINT = 'rmSafe/status'

/**
 * Endpoint that reports which native addon this install runs: our own build
 * (with the extra shell builtins) or the upstream package.
 */
export const NATIVE_STATUS_ENDPOINT = 'native/status'

/**
 * native/status result.
 *
 * `active` means the **file this process actually loaded** is our platform
 * package's addon; `fallback` means something else is running. The distinction
 * matters: an installed-but-shadowed package looks identical to a working one at
 * the package level, and that is exactly how a stale copy in the shared
 * `~/.omp/natives/` cache kept the Windows console fix from ever running.
 */
export type NativeStatusValue =
  | {
    status: 'active'
    platformTag: string
    packageName: string
    version: string
    /** Absolute path of the `.node` this process loaded. */
    loadedPath: string
  }
  | {
    status: 'fallback'
    platformTag: string
    reason:
      | 'platform-unsupported'
      | 'package-missing'
      | 'version-mismatch'
      /** A different build is loaded (stale cache copy, or upstream's addon). */
      | 'foreign-addon'
      /** Our package is installed but nothing has loaded an addon yet. */
      | 'addon-not-loaded'
    /** Absolute path of the loaded `.node`, when something is loaded. */
    loadedPath?: string
  }

/** Payload of a browser/detect call (currently empty). */
export interface BrowserDetectPayload {}

/** One detected browser as surfaced over the wire. */
export interface BrowserDetectItem {
  kind: 'edge' | 'chrome' | 'chromium' | 'cfr' | 'env'
  name: string
  path: string
}

/** Successful browser/detect result. */
export interface BrowserDetectValue {
  found: BrowserDetectItem[]
}

/** rmSafe/status result (mirrors RmSafeStatus from bash/rm-safe-status). */
export type RmSafeStatusValue =
  | { status: 'disabled' }
  | { status: 'failed'; reason: 'snapshot-unavailable' | 'cli-missing' | 'snapshot-write-failed' | 'runtime-not-effective' }
  | { status: 'injected'; runtime: 'function' | 'system' | 'unknown' }

/** Endpoint that lists agent presets with their status (roster + conflicts + template diff). */
export const PRESET_STATUS_ENDPOINT = 'presets/status'

/**
 * The preset ids this plugin **declares**. Single source of truth for both
 * halves: the host picks its own declarations out of the profile's composed
 * configuration, and the panel uses the list to tell "ours" from everything else.
 *
 * They ship as `@deepseek-ai/dsh-agent-preset` declaration rows in this
 * package's own bundle patches (`presets/<id>.patch.yml`), so installing the
 * plugin as a profile bundle declares them: no install step, no file copy, and
 * nothing written at startup.
 */
export const BUNDLED_PRESET_IDS: readonly string[] = ['tool-plus-standard', 'tool-plus-ptc']

/** Endpoint that applies one preset action to the active profile. */
export const PRESET_ACTION_ENDPOINT = 'presets/apply'

/** Endpoint that compares one preset against one of our declarations (read-only). */
export const PRESET_COMPARE_ENDPOINT = 'presets/compare'

/**
 * Loader row id a preset declaration is addressed by. A profile patch overrides
 * a declaration **by this id** — the harness's config editor locates the row by
 * id, and the override replaces the row's whole `config`.
 * @param presetId - The preset identity (the declaration's `config.id`).
 * @returns The row id as it appears in profile patches.
 */
export function profileRowId(presetId: string): string {
  return `preset-${presetId}`
}

/** One preset action the settings panel may ask for. */
export type PresetActionValue = 'upgrade' | 'align' | 'revert' | 'rebase'

/** Payload of a presets/apply call. */
export interface PresetActionPayload {
  /** The preset to act on. */
  id: string
  /**
   * `upgrade` disables the still-mounted official tool rows and nothing else;
   * `align` replaces the whole plugin list with one of our declarations;
   * `revert` removes the profile override so the row falls back to its bundled
   * declaration.
   */
  action: PresetActionValue
  /** Required for `align`: which of our declarations to align this preset to. */
  templateId?: string
}

/**
 * Where a preset comes from. dsh 0.1.7 dropped the registry's `trust` and `path`
 * fields, so the only distinction left is "this plugin declared it" versus
 * "something else did" (the shipped set, or another user-installed bundle).
 */
export type PresetSourceValue = 'ours' | 'other'

/** One preset change produced by an upgrade. */
export interface PresetChangeValue {
  /** The official tool row id that was handled. */
  id: string
  /** `disabled` = the row had no switch and got one; `flipped` = an existing value became `true`. */
  action: 'disabled' | 'flipped'
}

/** One agent preset as surfaced to the settings panel. */
export interface PresetStatusValue {
  id: string
  /** Loader row id in the profile patch (`preset-<id>`); absent when this profile has no such row. */
  entryId?: string
  name?: string
  description?: string
  source: PresetSourceValue
  /** Whether a session naming no preset composes this one. */
  isDefault: boolean
  /** Official tool rows this preset still mounts enabled (empty = nothing to disable). */
  conflicts: string[]
  clean: boolean
  /** The plugin list is not a readable row list — never rewritten. */
  unrecognized: boolean
  /** Why the registry cannot mount this preset, when it reported one. */
  broken?: string
  /** The user wrote an override for this row in the profile patch. */
  customized: boolean
  /** For our own presets: whether the effective content differs from the bundled declaration. */
  templateDiffers: boolean
  /** For our own presets: following the current official preset would change this row (drives the 推荐 tag). */
  followOfficial?: boolean
  /**
   * For our own presets: *what* differs (so the panel can say it instead of the
   * bare "differs", which reads as contradictory next to "nothing to adjust").
   * Absent when there is nothing to compare.
   */
  templateDelta?: PresetDeltaValue
  /** Rows in the effective plugin list, group children included (scale hint). */
  rowCount: number
}

/** One concrete difference between a preset's effective content and a template. */
export interface PresetDeltaItemValue {
  kind: 'changed' | 'only-yours' | 'only-template' | 'row-only-yours' | 'row-only-template'
  /**
   * Row path: a top-level row id (`tool-web`), or a group child
   * (`delegation/tool-ralph`). A bare id would point at the wrong row when a
   * nested row shares its id.
   */
  row: string
  /** Dotted path inside that row (e.g. `config.thresholdRatio`); empty for a row-level difference. */
  path: string
  /** Value in the preset's effective content (`only-template` / `row-only-template` omit it). */
  yours?: string
  /** Value in the template (`only-yours` / `row-only-yours` omit it). */
  template?: string
}

/** Concrete preset-vs-template differences; `items` is capped, `total` is not. */
export interface PresetDeltaValue {
  items: PresetDeltaItemValue[]
  total: number
  /** Full-population counts per group: your own edits vs the template being ahead. */
  yoursCount: number
  behindCount: number
}

/**
 * Whether one difference belongs to the "yours" group (you added or changed it)
 * rather than the "behind" group (the template has it, you do not). Lives in the
 * shared contract so host and client group the exact same way.
 * @param kind - The difference kind.
 * @returns True for the "yours" group.
 */
export function isYoursDelta(kind: PresetDeltaItemValue['kind']): boolean {
  return kind === 'changed' || kind === 'only-yours' || kind === 'row-only-yours'
}

/** One declaration we ship, as the panel's "compare with" picker needs it. */
export interface PresetTemplateValue {
  id: string
  name?: string
}

/** presets/compare request. */
export interface PresetComparePayloadValue {
  /** The preset being inspected (any preset in the roster). */
  presetId: string
  /** The declaration we ship to compare it against. */
  templateId: string
}

/**
 * presets/compare result: the full, uncapped comparison between one preset and
 * one of our declarations. `conflicts` answers "are our tools wired in", `items`
 * answers "how else does the content differ" (and is what the diff dialog shows).
 */
export interface PresetCompareValue {
  presetId: string
  templateId: string
  /** `unreadable` when either side cannot be resolved — nothing to compare. */
  status: 'ok' | 'unreadable'
  /** Official tool rows still mounted (empty = the plugin's tools are wired in). */
  conflicts: string[]
  /** Content is structurally identical (row order and formatting ignored). */
  identical: boolean
  /** Full-population counts: your own edits vs the template being ahead. */
  yoursCount: number
  behindCount: number
  /** Every difference, uncapped (the dialog scrolls). */
  items: PresetDeltaItemValue[]
}

/** presets/status result. */
export interface PresetStatusListValue {
  presets: PresetStatusValue[]
  /** Declarations this package ships (the "compare with" picker's options). */
  templates: PresetTemplateValue[]
  /**
   * Whether this deployment has an editable profile at all (`ctx.configEditor`
   * is present). Without it the panel can still show state but cannot write.
   */
  writable: boolean
  /**
   * Absolute path of a legacy `$DSH_HOME/.agent-presets` directory, present only
   * when one still exists and is non-empty. dsh 0.1.7 reads no such directory —
   * it is a cleanup hint for users upgrading from the directory mechanism, not a
   * feature of this deployment.
   */
  legacyPresetRoot?: string
}

/** presets/apply result. */
export interface PresetActionResultValue {
  ok: boolean
  changed: boolean
  /** Why nothing was written, or why the write failed (one line for the panel). */
  reason?: string
  /**
   * The `<profile patch>.bak-<version>` copy taken before this write, when the
   * patch already existed. One backup per profile, written once and never
   * overwritten, so it always holds the earliest pre-change state.
   */
  backupPath?: string
  changes: PresetChangeValue[]
}

/** Endpoint that reports the bash init script state (content included). */
export const BASH_INIT_STATUS_ENDPOINT = 'bash/initStatus'

/** Endpoint that writes the user's init script copy. */
export const BASH_INIT_SAVE_ENDPOINT = 'bash/initSave'

/** Endpoint that deletes the user copy (back to the built-in default). */
export const BASH_INIT_RESET_ENDPOINT = 'bash/initReset'

/** Endpoint that sources a candidate script in a fresh shell and reports the effect. */
export const BASH_INIT_TEST_ENDPOINT = 'bash/initTest'

/** bash/initStatus result: everything the settings dialog needs to open. */
export interface BashInitStatusValue {
  /** Whether the script is sourced at all. */
  enabled: boolean
  /** Absolute path of the user copy. */
  path: string
  /** Content a shell would source right now (user copy or built-in default). */
  source: 'user' | 'default'
  /** Whether the user copy exists on disk. */
  exists: boolean
  /** Content a shell would source right now. */
  content: string
  /** Read failure or the tail of the shell's init log, when present. */
  lastError?: string
}

/** bash/initSave request. */
export interface BashInitSavePayload {
  content: string
}

/** bash/initTest request; absent content tests the current effective script. */
export interface BashInitTestPayload {
  content?: string
}

/** bash/initTest result: what the script itself printed when sourced. */
export interface BashInitTestValue {
  exitCode?: number
  /** stdout + stderr of the sourced script, verbatim. */
  output: string
  durationMs: number
}


/** Endpoint that lists every command the shell can resolve right now. */
export const COMMAND_LIST_ENDPOINT = 'command/list'

/** Endpoint that probes one command (type -a / command -v / --version). */
export const COMMAND_PROBE_ENDPOINT = 'command/probe'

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

/** Where one row comes from, as the panel labels it. */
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

/** command/probe request. */
export interface CommandProbePayload {
  name: string
}

/** command/probe result: the raw lines the shell printed. */
/** One resolution candidate returned by `type -a`. */
export interface CommandResolutionStep {
  kind: 'alias' | 'function' | 'builtin' | 'file' | 'keyword' | 'other'
  detail: string
  active: boolean
}

/** command/probe result: structured resolution chain + raw lines fallback. */
export interface CommandProbeValue {
  lines: string[]
  resolutions: CommandResolutionStep[]
  resolved: string
  versionLines: string[]
  versionExitCode: number | null
  durationMs: number
}

/** One execution result from command/debug. */
export interface CommandDebugRunResult {
  output: string
  exitCode: number | null
  durationMs: number
  truncated: boolean
  timedOut: boolean
}

/** command/debug request: either single command + args/stdin or a full shell script. */
export interface CommandDebugPayload {
  name?: string
  args?: string
  stdin?: string
  script?: string
  compareWithSystem?: boolean
  systemPath?: string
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
