/**
 * Wire contract of the preset endpoints (`presets/*`).
 * @module @xiaoso/dsh-tool-plus/rpc/presets
 */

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

/** One agent preset as surfaced to the settings panel. */
export interface PresetStatusValue {
  id: string
  /** Loader row id in the profile patch (`preset-<id>`); absent when this profile has no such row. */
  entryId?: string
  name?: string
  source: PresetSourceValue
  /** Official tool rows this preset still mounts enabled (empty = nothing to disable). */
  conflicts: string[]
  /** The plugin list is not a readable row list — never rewritten. */
  unrecognized: boolean
  /** Why the registry cannot mount this preset, when it reported one. */
  broken?: string
  /** The user wrote an override for this row in the profile patch. */
  customized: boolean
  /** For our own presets: following the current official preset would change this row (drives the 推荐 tag). */
  followOfficial: boolean
  /** The preset mounts this plugin's compaction rows, so the 压缩 settings reach it. */
  ourCompaction: boolean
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

/** One declaration we ship, as the panel's "compare with" picker needs it. */
export interface PresetTemplateValue {
  id: string
  name?: string
}

/** presets/compare request. */
export interface PresetComparePayload {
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
  /** Every difference, uncapped (the dialog scrolls); row order does not count as one. */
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
  /** Why the action failed (one line for the panel). */
  reason?: string
  /**
   * The `<profile patch>.bak-<version>` copy taken before this write, when the
   * patch already existed. One backup per profile, written once and never
   * overwritten, so it always holds the earliest pre-change state.
   */
  backupPath?: string
  /** Tool rows an `upgrade` switched off; empty for the actions that replace the whole list. */
  changes: string[]
}
