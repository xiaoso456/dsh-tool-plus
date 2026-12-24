/**
 * Wire contract of the preset endpoints (`presets/*`).
 * @module @xiaoso/dsh-tool-plus/rpc/presets
 */

/** Endpoint that lists the agent presets this plugin's tools can serve, with the state of each. */
export const PRESET_STATUS_ENDPOINT = 'presets/status'

/** Endpoint that applies one action to one preset of the active profile. */
export const PRESET_ACTION_ENDPOINT = 'presets/apply'

/**
 * The preset ids this plugin **declares**. Single source of truth for both
 * halves: the host picks its own declarations out of the profile's composed
 * configuration, and the panel lists them apart from everything else.
 *
 * They ship as `@deepseek-ai/dsh-agent-preset` declaration rows in this
 * package's own bundle patches (`presets/<id>.patch.yml`), so installing the
 * plugin as a profile bundle declares them: no install step, no file copy, and
 * nothing written at startup.
 */
export const BUNDLED_PRESET_IDS: readonly string[] = ['tool-plus-standard', 'tool-plus-ptc']

/**
 * What the panel can do to a preset.
 *
 * DSH's built-in presets only take `release`; they stay as DSH ships them.
 *
 * - `sync`: put this plugin's tools and compaction in place of the official
 *   ones, and leave everything else, the user's own changes included;
 * - `release`: the way back from `sync`; not for our own presets;
 * - `update`: replace the whole preset with its latest version (the original as
 *   declared today plus our part). The user's own changes to it are lost.
 */
export type PresetActionValue = 'sync' | 'release' | 'update'

/** Payload of a presets/apply call. */
export interface PresetActionPayload {
  /** The preset to act on. */
  id: string
  action: PresetActionValue
}

/** A part of a preset that `sync` replaces. */
export type OfficialPartValue = 'tool-bash' | 'tool-pwsh' | 'tool-fs' | 'tool-fs-search' | 'compaction'

/**
 * Whether a preset can be used at all: `broken` = the host cannot mount it,
 * `unreadable` = its plugin list is not a row list, `missing` = this profile
 * declares no row for it.
 */
export type PresetHealthValue = 'ok' | 'broken' | 'unreadable' | 'missing'

/** One preset as the settings panel shows it. */
export interface PresetStatusValue {
  id: string
  name?: string
  /** This plugin ships it. */
  own: boolean
  /** DSH ships it. Listed only while it still runs on our tools, which earlier versions of this plugin allowed. */
  builtIn: boolean
  /** The user's own profile declares it, rather than some package. */
  userMade: boolean
  health: PresetHealthValue
  /** Why the host cannot mount it, in the host's words. */
  reason?: string
  /** It runs on this plugin's tools. Always so for our own. */
  on: boolean
  /** The parts that still run the official implementation. */
  official: OfficialPartValue[]
  /** It mounts this plugin's compaction, so the 压缩 settings reach it. */
  ourCompaction: boolean
  /** It may hold changes of the user's that `update` would overwrite. */
  edited: boolean
  /** `update` would change it. */
  outdated: boolean
  /** What `update` would change. Empty for a list that cannot be read. */
  changes: PresetChangeValue[]
}

/** One place an update changes. */
export interface PresetChangeValue {
  kind: 'changed' | 'added' | 'removed'
  /**
   * Row path: a top-level row id (`tool-web`), or a group child
   * (`delegation/tool-ralph`). A bare id would point at the wrong row when a
   * nested row shares its id.
   */
  row: string
  /** Dotted path inside that row (e.g. `config.thresholdRatio`); empty when the whole row comes or goes. */
  path: string
  /** Value today; absent for `added` and for whole rows. */
  now?: string
  /** Value after the update; absent for `removed` and for whole rows. */
  next?: string
}

/** presets/status result. */
export interface PresetStatusListValue {
  /** Ours first, then every other preset that has something this plugin can replace, DSH's own left out. */
  presets: PresetStatusValue[]
  /** This deployment has an editable profile. Without it the panel shows state but cannot write. */
  writable: boolean
}

/** presets/apply result. */
export interface PresetActionResultValue {
  ok: boolean
  changed: boolean
  /** Why the action failed (one line for the panel). */
  reason?: string
  /** The copy of the profile patch taken because this action overwrote changes of the user's. */
  backupPath?: string
}
