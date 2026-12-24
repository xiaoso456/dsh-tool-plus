/**
 * Host half of the preset surface: read the deployment's declared presets and
 * apply the panel's actions through the harness's own config editor.
 *
 * WHY WE DO NOT WRITE FILES OURSELVES: `ctx.configEditor.edit()` takes the
 * profile lock, serializes with HMR, validates the next config through the
 * Loader's own waterfall, writes atomically, rolls back on a failed reconcile,
 * and refuses when a home patch or `--patch` overlay would defeat the edit. It
 * also gives us the way back for free: handing it the declared config makes it
 * delete the override.
 *
 * Services are resolved per call, so a deployment that mounts the editor after
 * this plugin still works instead of caching an early `undefined`.
 *
 * The decisions live in `src/presets/**` (pure); this module resolves services
 * and shapes results.
 * @module @xiaoso/dsh-tool-plus/host/preset-host
 */

import { isBuiltInPreset } from '@deepseek-ai/dsh-agent-preset-registry/display'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { planPresetAction, readPreset, type PresetFacts } from '../presets/plan.ts'
import { OFFICIAL_BASE_OF } from '../presets/rebase.ts'
import { sameValue } from '../presets/rows.ts'
import type { PresetConfig } from '../presets/stamp.ts'
import {
  BUNDLED_PRESET_IDS,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetHealthValue,
  type PresetStatusListValue,
  type PresetStatusValue,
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
  /** The config the row was declared with, without the profile's override. */
  inherited: Record<string, unknown>
  /** The profile patch itself declares this row: the user wrote it. */
  inserted?: boolean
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

/** A preset declaration is the Loader row `preset-<id>`. */
const ROW_PREFIX = 'preset-'

/** What the profile says about one preset. */
interface ProfileRow {
  entry: EntryLike
  userMade: boolean
  current: PresetConfig
  declared: PresetConfig
}

/** One preset this deployment declares, whoever declared it. */
interface DeclaredPreset {
  id: string
  name?: string
  /** Why the registry cannot mount it, in the registry's words. */
  broken?: string
  /** Absent when this profile carries no row for it. */
  row?: ProfileRow
}

/** The registry's roster. A broken registry must not take down the rows the config editor can still show. */
async function rosterOf(ctx: PresetHostCtx): ReturnType<AgentPresetsLike['list']> {
  try {
    return await (ctx.get('agentPresets') as AgentPresetsLike | undefined)?.list() ?? []
  } catch {
    return []
  }
}

/** Every preset row of the profile by preset id. Rows a bundle patch inserts are among them. */
function profileRows(editor: ConfigEditorLike | undefined): ReadonlyMap<string, ProfileRow> {
  return new Map((editor?.configuration() ?? []).flatMap(({ entry, inherited, inserted }) => {
    if (!entry.options.id.startsWith(ROW_PREFIX)) return []
    // A row whose config is unusable still gets a stable identity from its row id.
    const id = typeof inherited.id === 'string' ? inherited.id : entry.options.id.slice(ROW_PREFIX.length)
    return [[id, { entry, userMade: inserted === true, current: (entry.options.config ?? {}) as PresetConfig, declared: inherited }] as const]
  }))
}

/**
 * Every preset this deployment declares: ours first, then the rest in the
 * registry's own order.
 *
 * Ours are ALWAYS in it, even when neither the registry nor the config editor
 * knows them: "this profile carries no declaration row for the plugin" is a state
 * the panel has to be able to explain, not silently omit.
 */
async function survey(ctx: PresetHostCtx): Promise<{
  /** Absent when this deployment has no editable profile. */
  editor: ConfigEditorLike | undefined
  presets: readonly DeclaredPreset[]
  factsOf: (id: string, row: ProfileRow) => PresetFacts
}> {
  const editor = ctx.get('configEditor') as ConfigEditorLike | undefined
  const rows = profileRows(editor)
  const roster = new Map((await rosterOf(ctx)).map(preset => [preset.id, preset]))
  return {
    editor,
    presets: [...new Set([...BUNDLED_PRESET_IDS, ...roster.keys()])].map((id) => {
      const row = rows.get(id)
      const name = roster.get(id)?.name ?? row?.current.name
      const broken = roster.get(id)?.broken
      return {
        id,
        ...(typeof name === 'string' ? { name } : {}),
        ...(broken === undefined ? {} : { broken }),
        ...(row === undefined ? {} : { row }),
      }
    }),
    factsOf: (id, { current, declared }) => ({
      own: BUNDLED_PRESET_IDS.includes(id),
      // As declared: a name the user gave it does not make it theirs.
      builtIn: isBuiltInPreset({ id, name: declared.name as string | undefined }),
      current,
      declared,
      // The official preset as declared: what the user changed in it does not leak into ours.
      official: rows.get(OFFICIAL_BASE_OF[id] ?? '')?.declared.plugins,
    }),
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
 * Copy the profile patch aside before an action overwrites something the user
 * wrote there: `<patch>.bak-<plugin version>`, then `-2`, `-3` … so that no
 * earlier copy is lost. A copy with the same content is used again.
 * @returns the backup path, or undefined when there was nothing to copy.
 */
function backupProfilePatch(documentPath: string): string | undefined {
  if (!existsSync(documentPath)) return undefined
  const base = `${documentPath}.bak-${pluginVersion()}`
  for (let copy = 1; ; copy += 1) {
    const target = copy === 1 ? base : `${base}-${copy}`
    if (existsSync(target)) {
      if (readFileSync(target).equals(readFileSync(documentPath))) return target
      continue
    }
    // A failed copy propagates: the caller turns it into a refusal, because
    // changing the file without its safety net is worse than not changing it.
    copyFileSync(documentPath, target)
    return target
  }
}

function failure(reason: string): PresetActionResultValue {
  return { ok: false, changed: false, reason }
}

const NOTHING_READ = { on: false, official: [], ourCompaction: false, edited: false, outdated: false, changes: [] } satisfies Partial<PresetStatusValue>

/** Answer `presets/status`. */
export async function listPresetStatuses(ctx: PresetHostCtx): Promise<PresetStatusListValue> {
  const { editor, presets, factsOf } = await survey(ctx)
  return {
    presets: presets.flatMap(({ id, name, broken, row }): PresetStatusValue[] => {
      const own = BUNDLED_PRESET_IDS.includes(id)
      // Someone else's preset without a row, or with nothing to replace, is none of our business.
      if (row === undefined && !own) return []
      const facts = row === undefined ? undefined : factsOf(id, row)
      const { readable, replaceable, ...reading } = facts === undefined
        ? { readable: false, replaceable: false, ...NOTHING_READ }
        : readPreset(facts)
      if (!own && readable && !replaceable) return []
      const builtIn = facts?.builtIn ?? false
      if (builtIn && !reading.on) return []
      const health: PresetHealthValue = broken !== undefined ? 'broken' : row === undefined ? 'missing' : readable ? 'ok' : 'unreadable'
      return [{
        id,
        ...(name === undefined ? {} : { name }),
        own,
        builtIn,
        userMade: row?.userMade ?? false,
        health,
        ...(broken === undefined ? {} : { reason: broken }),
        ...reading,
      }]
    }),
    writable: editor !== undefined,
  }
}

/**
 * Answer `presets/apply`: plan the action and, when it changes something, have
 * the harness's own config editor write it.
 * @returns the action result, never throwing.
 */
export async function applyPresetAction(ctx: PresetHostCtx, id: string, action: PresetActionValue): Promise<PresetActionResultValue> {
  try {
    const { editor, presets, factsOf } = await survey(ctx)
    const preset = presets.find(item => item.id === id)
    if (preset === undefined) return failure(`unknown preset: ${id}`)
    if (editor === undefined) return failure('this deployment has no editable profile: ctx.configEditor is unavailable')
    if (preset.row === undefined) {
      return failure(`this profile has no row ${ROW_PREFIX}${id}; install the plugin as a profile bundle so its patch declares the preset`)
    }

    const facts = factsOf(id, preset.row)
    const planned = planPresetAction(facts, action)
    if (!planned.ok) return failure(planned.reason)
    // Every edit rewrites the profile and reloads it, even with the same content.
    if (sameValue(planned.config, facts.current)) return { ok: true, changed: false }

    const backupPath = action === 'update' && readPreset(facts).edited ? backupProfilePatch(editor.documentPath) : undefined
    await editor.edit(preset.row.entry, (current, declared) => {
      // Planned again on what the file says under the lock, so a change made meanwhile is not written over.
      const settled = planPresetAction({ ...facts, current, declared }, action)
      return settled.ok ? settled.config : current
    })
    return { ok: true, changed: true, ...(backupPath === undefined ? {} : { backupPath }) }
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error))
  }
}
