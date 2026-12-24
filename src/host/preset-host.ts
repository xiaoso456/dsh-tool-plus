/**
 * Host half of the preset surface: read the deployment's declared presets and
 * apply the panel's actions through the harness's own config editor.
 *
 * WHY WE DO NOT WRITE FILES OURSELVES: `ctx.configEditor.edit()` takes the
 * profile lock, serializes with HMR, validates the next config through the
 * Loader's own waterfall, writes atomically, rolls back on a failed reconcile,
 * and refuses when a home patch or `--patch` overlay would defeat the edit. It
 * also gives us "revert to the bundled declaration" for free: handing back the
 * inherited config makes it delete the override's `config` key.
 *
 * Services are resolved per call, so a deployment that mounts the editor after
 * this plugin still works instead of caching an early `undefined`.
 *
 * The decisions live in `src/presets/**` (pure); this module resolves services
 * and shapes results.
 * @module @xiaoso/dsh-tool-plus/host/preset-host
 */

import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { comparePlugins } from '../presets/compare.ts'
import { mountedConflicts } from '../presets/conflicts.ts'
import { planPresetAction } from '../presets/plan.ts'
import { mountsOurCompaction, OFFICIAL_BASE_OF, rebasePlugins, type RebaseResult } from '../presets/rebase.ts'
import { isRowList, sameValue } from '../presets/rows.ts'
import {
  BUNDLED_PRESET_IDS,
  profileRowId,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetCompareValue,
  type PresetStatusListValue,
} from '../rpc/presets.ts'

/** The context slice this module needs: Cordis service lookup only. */
export interface PresetHostCtx {
  get(name: string): unknown
}

/** Structural view of one addressable Loader entry. */
interface EntryLike {
  options: { id: string; config?: unknown }
}

/** One `configEditor.configuration()` row. */
interface ConfigurationRowLike {
  entry: EntryLike
  /** The bundled layer's config (our shipped declaration). */
  inherited: Record<string, unknown>
  /** The profile layer's config; `{}` when the user never overrode the row. */
  override: Record<string, unknown>
}

/**
 * The slice of `@deepseek-ai/dsh-config-editor` this plugin uses. Declared
 * structurally so the plugin keeps zero build-time coupling to a package it
 * never bundles.
 */
export interface ConfigEditorLike {
  /** Absolute path of the profile patch this editor writes. */
  readonly documentPath: string
  configuration(): readonly ConfigurationRowLike[]
  edit(
    entry: EntryLike,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void>
}

/** The slice of the preset registry this plugin uses: every declared preset, broken ones included. */
interface AgentPresetsLike {
  list(): Promise<readonly { readonly id: string; readonly name?: string; readonly broken?: string }[]>
}

/** One preset this deployment declares, whoever declared it. */
interface DeclaredPreset {
  id: string
  /** This plugin declared it, so its whole content is ours to rewrite. */
  ours: boolean
  name?: string
  /** Why the registry cannot mount it, in the registry's words. */
  broken?: string
  /** The Loader row an action edits; absent when this profile carries none. */
  entry?: EntryLike
  /** `config.plugins` in effect, and as the bundle declares it. The shape is the host's, so unknown. */
  plugins?: unknown
  bundled?: unknown
  /** The profile layer overrides this row. The override replaces the whole `config`, so any key counts. */
  customized: boolean
}

/** What the profile says about each preset, by preset id. */
type ProfileRows = ReadonlyMap<string, Omit<DeclaredPreset, 'id' | 'ours'>>

/** What one pass over the deployment found. */
interface Deployment {
  /** Absent when this deployment has no editable profile. */
  editor: ConfigEditorLike | undefined
  /** The profile's own preset rows, listed in the roster or not. */
  rows: ProfileRows
  presets: DeclaredPreset[]
}

/** The registry's roster. A broken registry must not take down the rows the config editor can still show. */
async function rosterOf(ctx: PresetHostCtx): ReturnType<AgentPresetsLike['list']> {
  try {
    return await (ctx.get('agentPresets') as AgentPresetsLike | undefined)?.list() ?? []
  } catch {
    return []
  }
}

/** Every addressable `preset-*` row of the profile by preset id. Rows a bundle patch inserts are among them. */
function profileRows(editor: ConfigEditorLike | undefined): ProfileRows {
  const rows = new Map<string, Omit<DeclaredPreset, 'id' | 'ours'>>()
  const prefix = profileRowId('')
  for (const { entry, inherited, override } of editor?.configuration() ?? []) {
    if (!entry.options.id.startsWith(prefix)) continue
    const effective = (entry.options.config ?? {}) as Record<string, unknown>
    const declared = { ...effective, ...inherited }
    // A row whose config is unusable still gets a stable identity from its row id.
    const id = typeof declared.id === 'string' ? declared.id : entry.options.id.slice(prefix.length)
    rows.set(id, {
      entry,
      ...(typeof declared.name === 'string' ? { name: declared.name } : {}),
      plugins: effective.plugins,
      bundled: inherited.plugins,
      customized: Object.keys(override).length > 0,
    })
  }
  return rows
}

/**
 * Collect every declared preset this deployment can see: ours first (the panel's
 * subject), then the rest in the registry's own order.
 *
 * Ours are ALWAYS listed, even when neither the registry nor the config editor
 * knows them: "this profile carries no declaration row for the plugin" is a state
 * the panel has to be able to explain, not silently omit.
 */
async function survey(ctx: PresetHostCtx): Promise<Deployment> {
  const editor = ctx.get('configEditor') as ConfigEditorLike | undefined
  const rows = profileRows(editor)
  const roster = new Map((await rosterOf(ctx)).map(({ id, name, broken }) => [id, {
    ...(name === undefined ? {} : { name }),
    ...(broken === undefined ? {} : { broken }),
  }]))
  const ids = new Set([...BUNDLED_PRESET_IDS, ...roster.keys()])
  return {
    editor,
    rows,
    presets: [...ids].map(id => ({
      id,
      ours: BUNDLED_PRESET_IDS.includes(id),
      customized: false,
      ...rows.get(id),
      ...roster.get(id),
    })),
  }
}

/**
 * What one of our presets becomes when it follows the official preset this
 * environment ships today. Read from the official row's bundled layer, so a
 * user's own override of the official preset does not leak into ours.
 */
function followOfficial(rows: ProfileRows, presetId: string): RebaseResult {
  const officialId = OFFICIAL_BASE_OF[presetId]
  if (officialId === undefined) return { ok: false, reason: `${presetId} has no official baseline to follow` }
  const official = rows.get(officialId)
  if (official === undefined) return { ok: false, reason: `official preset ${officialId} is not declared in this environment` }
  return rebasePlugins(official.bundled)
}

/** The plugin list one of our declarations ships with. */
function templatePlugins(presets: readonly DeclaredPreset[], templateId: string | undefined): unknown {
  return presets.find(preset => preset.ours && preset.id === templateId)?.bundled
}

/**
 * The pre-0.1.7 user preset directory, reported ONLY as a cleanup hint.
 *
 * dsh reads no directory any more ("Definitions are ordinary plugin rows; the
 * registry neither scans directories nor accepts preset paths"), so a leftover
 * `$DSH_HOME/.agent-presets` is dead weight. We surface its path so the panel can
 * tell the user it is safe to delete; we never read or write presets through it.
 * @returns the absolute path when the directory exists and holds entries.
 */
function legacyPresetRoot(): string | undefined {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const dir = join(home, '.agent-presets')
  try {
    return readdirSync(dir).length > 0 ? dir : undefined
  } catch {
    return undefined
  }
}

/**
 * This plugin's own version, for the backup file name.
 *
 * Probes two candidates because the module URL differs between the built single
 * file (`lib/index.mjs` → `../package.json` is the package root) and the source
 * tree under test (`src/host/…` → `../../package.json`). Falls back to
 * `'unknown'` rather than failing an action over a cosmetic label.
 * @returns the version string, or `'unknown'`.
 */
function pluginVersion(): string {
  for (const candidate of ['../package.json', '../../package.json']) {
    try {
      const raw = JSON.parse(readFileSync(fileURLToPath(new URL(candidate, import.meta.url)), 'utf8')) as { version?: unknown }
      if (typeof raw.version === 'string' && raw.version.length > 0) return raw.version
    } catch {
      // Keep probing: the other candidate covers the other layout.
    }
  }
  return 'unknown'
}

/**
 * Copy the profile patch aside before we change it.
 *
 * The config editor already gives us atomicity and rollback, but NOT a durable
 * "what it looked like before" artifact — and `align` overwrites content the
 * user may have written there. This restores the pre-0.1.10 affordance exactly:
 * one `<patch>.bak-<plugin version>` beside the patch, written once and never
 * overwritten, so the earliest pre-change state survives repeated actions.
 * @param documentPath - the profile patch the editor is about to rewrite.
 * @returns the backup path, or undefined when there was nothing to copy.
 */
function backupProfilePatch(documentPath: string): string | undefined {
  if (!existsSync(documentPath)) return undefined
  const target = `${documentPath}.bak-${pluginVersion()}`
  if (existsSync(target)) return target
  // A failed copy propagates: the caller turns it into a refusal, because
  // changing the file without its safety net is worse than not changing it.
  copyFileSync(documentPath, target)
  return target
}

/** One failure in the gateway's shape. */
function failure(reason: string): PresetActionResultValue {
  return { ok: false, changed: false, reason, changes: [] }
}

/** Answer `presets/status`. */
export async function listPresetStatuses(ctx: PresetHostCtx): Promise<PresetStatusListValue> {
  const { editor, rows, presets } = await survey(ctx)
  const legacy = legacyPresetRoot()
  return {
    presets: presets.map(({ id, ours, name, broken, entry, plugins, customized }) => {
      const official = followOfficial(rows, id)
      return {
        id,
        ...(entry === undefined ? {} : { entryId: entry.options.id }),
        ...(name === undefined ? {} : { name }),
        source: ours ? 'ours' as const : 'other' as const,
        conflicts: isRowList(plugins) ? mountedConflicts(plugins) : [],
        unrecognized: !isRowList(plugins),
        ...(broken === undefined ? {} : { broken }),
        customized,
        followOfficial: official.ok && !sameValue(official.plugins, plugins),
        ourCompaction: isRowList(plugins) && mountsOurCompaction(plugins),
      }
    }),
    templates: presets.filter(preset => preset.ours).map(({ id, name }) => (name === undefined ? { id } : { id, name })),
    writable: editor !== undefined,
    ...(legacy === undefined ? {} : { legacyPresetRoot: legacy }),
  }
}

/**
 * Answer `presets/apply` by planning the action and, when it is worth writing,
 * delegating the write to the harness's own config editor.
 * @param templateId - the align target (`align` only).
 * @returns the action result, never throwing.
 */
export async function applyPresetAction(
  ctx: PresetHostCtx,
  presetId: string,
  action: PresetActionValue,
  templateId?: string,
): Promise<PresetActionResultValue> {
  try {
    const { editor, rows, presets } = await survey(ctx)
    const preset = presets.find(item => item.id === presetId)
    if (preset === undefined) return failure(`unknown preset: ${presetId}`)
    if (editor === undefined) return failure('this deployment has no editable profile: ctx.configEditor is unavailable')
    if (preset.entry === undefined) {
      return failure(
        `this profile has no addressable row for ${presetId} (expected id ${profileRowId(presetId)}); `
        + 'install the plugin as a profile bundle so its patch declares the preset',
      )
    }

    const plan = planPresetAction({
      action,
      ours: preset.ours,
      customized: preset.customized,
      plugins: preset.plugins,
      bundled: preset.bundled,
      template: templatePlugins(presets, templateId),
      official: followOfficial(rows, presetId),
    })
    if (plan.kind === 'refused') return failure(plan.reason)
    if (plan.kind === 'noop') return { ok: true, changed: false, changes: [] }

    // Safety net first: the editor keeps atomicity, this keeps the "before".
    const backupPath = backupProfilePatch(editor.documentPath)
    // The override replaces the row's whole `config`, so everything but the plugins is restated.
    await editor.edit(preset.entry, plan.kind === 'revert'
      ? (_current, inherited) => inherited
      : current => ({ ...current, plugins: plan.rewrite(current.plugins) }))
    return {
      ok: true,
      changed: true,
      ...(backupPath === undefined ? {} : { backupPath }),
      changes: plan.kind === 'rewrite' ? plan.changes : [],
    }
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error))
  }
}

/**
 * Answer `presets/compare`: one preset's effective plugins against one of our
 * declarations. A side that cannot be resolved reports `unreadable`, which the
 * panel renders as a red dot, not a failed call.
 */
export async function comparePresetAgainstTemplate(
  ctx: PresetHostCtx,
  presetId: string,
  templateId: string,
): Promise<PresetCompareValue> {
  const { presets } = await survey(ctx)
  const preset = presets.find(item => item.id === presetId)
  return { presetId, templateId, ...comparePlugins(preset?.plugins, templatePlugins(presets, templateId)) }
}
