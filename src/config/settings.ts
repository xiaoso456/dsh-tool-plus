/**
 * The plugin's settings on the host side: the schema the Loader parses and
 * serves, and the resolved config the tools read. Both are derived from the
 * field table (`fields.ts`); this module adds no field of its own.
 * @module @xiaoso/dsh-tool-plus/settings
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Type-only: pulls the `ctx.settings` Context merge (SettingsProvider surface).
import type {} from '@deepseek-ai/dsh-settings'
import { TOOL_PLUS_SETTING_FIELDS, type CompactionMethodId, type ToolPlusField, type ToolPlusSettings } from './fields.ts'

/**
 * The Loader commits a settings write into this plugin's live config
 * references and announces the changed paths on the owning fiber
 * (`@deepseek-ai/cordis-plugin-loader` declares this event). The declaration
 * lives in the Loader package, which a business plugin does not depend on, so
 * the one event this module consumes is spelled here — copied verbatim from the
 * Loader's own declaration, so a future signature change fails loudly here
 * instead of silently missing the notification.
 */
declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Volatile config values were committed into the running fiber without a remount; dispatched to the owning fiber only.
     * @param paths - changed config paths as key arrays; every value is committed before dispatch.
     * @mode emit
     */
    'loader/volatile-update'(paths: readonly (readonly string[])[]): void
  }
}

/**
 * Protocol key `@deepseek-ai/cosmokit` stamps on a live config reference.
 * `Symbol.for` keeps the check valid across copies of the shared library — the
 * reason cosmokit's own `isVolatile` resolves the same key.
 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/**
 * Whether a parsed value is one of the Loader's live config references.
 *
 * `@deepseek-ai/cordis` re-exports the `Volatile` TYPE only, and cosmokit —
 * which owns the runtime check — is not a dependency of this package, so the
 * protocol is read here instead of imported.
 * @param value - a parsed config value.
 * @returns whether the value is a live reference.
 */
function isLiveField(value: unknown): value is Volatile<unknown> {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/** One retention window; `middle` keeps head and tail, `head`/`tail` keep one of them. */
type RetentionMode = 'head' | 'tail' | 'middle'

/** How the text a settled background job reports back is truncated. */
export interface OutputTruncateConfig {
  strategy: 'bytes' | 'lines'
  /** Threshold, in `strategy` units, below which the text is kept whole. */
  triggerBytes: number
  triggerLines: number
  bytes: { mode: RetentionMode; headBytes: number; tailBytes: number }
  lines: { mode: RetentionMode; headLines: number; tailLines: number }
}

/** How our presets compact a conversation. */
export interface CompactionConfig {
  readonly enabled: boolean
  /** The methods that are switched on, first choice first. */
  readonly methods: readonly CompactionMethodId[]
  /** When to compact: at a share of the window or at a context size. Undefined follows the preset. */
  readonly trigger?: { readonly unit: 'percent' | 'tokens'; readonly value: number }
  readonly keepTokens: number
  readonly writeAhead: boolean
  /** How far below the trigger to start writing; 0 uses upstream's rule. */
  readonly writeAheadTokens: number
  /** Drop a read once a newer read of the same file replaced it. */
  readonly dropSupersededReads: boolean
  /** End a summary with where the host's log of the whole conversation is. */
  readonly historyPath: boolean
  /** How often a request to the model is sent again after a failure that may pass. */
  readonly retries: number
  /** How long one handoff may take, retries included; 0 sets no limit. */
  readonly handoffTimeoutSeconds: number
  /** The most the model may write for a handoff or a summary; 0 leaves it to the model. */
  readonly summaryMaxTokens: number
  readonly soft: {
    readonly outputMaxChars: number
    readonly includeThinking: boolean
    /** Undefined uses the session's own model. */
    readonly model?: { readonly provider: string; readonly model: string }
  }
}

/** Every setting with its default filled in, plus the grouped views some features take. */
export interface RuntimeConfig extends ToolPlusSettings {
  outputTruncate: OutputTruncateConfig
  compaction: CompactionConfig
}

/** The settings document: what a user or a composition entry may set. */
export type Config = Partial<ToolPlusSettings>

function schemaOf(field: ToolPlusField) {
  switch (field.kind) {
    case 'boolean': return z.boolean().default(field.default as boolean).volatile()
    case 'number': return z.number().default(field.default as number).volatile()
    case 'model':
    case 'text': return z.string().default(field.default as string).volatile()
    case 'tools': return z.array(z.string()).default([...field.default as readonly string[]]).volatile()
    case 'order': return z.array(z.union((field.options ?? []).map(option => option.value))).default([...field.default as readonly string[]]).volatile()
    default: {
      const values = [...(field.options ?? []).map(option => option.value), ...Object.keys(field.retired ?? {})]
      return z.union(values).default(field.default as string).volatile()
    }
  }
}

/**
 * The schema behind the settings namespace. Every field is `.volatile()`:
 * the settings service serves and writes exactly the fields declared live.
 */
export const Config = z.object(
  Object.fromEntries(TOOL_PLUS_SETTING_FIELDS.map(field => [field.name, schemaOf(field)])),
) as unknown as z<Config, LiveConfig>

/** A number that makes no sense as a trigger leaves the preset in charge. */
function compactionTrigger({ compactionTrigger: unit, compactionTriggerPercent, compactionTriggerTokens }: ToolPlusSettings): CompactionConfig['trigger'] {
  if (unit === 'preset') return undefined
  const value = unit === 'percent' ? compactionTriggerPercent : compactionTriggerTokens
  return value > 0 ? { unit, value } : undefined
}

/** `provider/model`, where the model's own name may contain more slashes. */
function modelRoute(value: string): { provider: string; model: string } | undefined {
  const slash = value.indexOf('/')
  return slash <= 0 || slash === value.length - 1 ? undefined : { provider: value.slice(0, slash), model: value.slice(slash + 1) }
}

/** What the Loader hands `apply`: one stable reference per field, read through `.get()`. */
export type LiveConfig = { [K in keyof ToolPlusSettings]: Volatile<ToolPlusSettings[K]> }

/** The nearest value a field allows: a file edited by hand can hold any number. */
function withinBounds(value: unknown, bounds: ToolPlusField['wholeBetween']): unknown {
  return bounds === undefined || typeof value !== 'number' ? value : Math.min(bounds[1], Math.max(bounds[0], Math.trunc(value)))
}

/**
 * Fill in defaults, translate retired values and keep numbers within their bounds.
 * @param input - the entry's live config, or a plain (possibly partial) document.
 */
export function resolveConfig(input: Config | LiveConfig): RuntimeConfig {
  const given = input as Record<string, unknown>
  const settings = Object.fromEntries(TOOL_PLUS_SETTING_FIELDS.map(({ name, default: fallback, retired, wholeBetween }) => {
    const value = isLiveField(given[name]) ? given[name].get() : given[name]
    return [name, value == null ? fallback : retired?.[String(value)] ?? withinBounds(value, wholeBetween)]
  })) as ToolPlusSettings
  return {
    ...settings,
    outputTruncate: {
      strategy: settings.outputTruncateStrategy,
      triggerBytes: settings.outputTruncateTriggerBytes,
      triggerLines: settings.outputTruncateTriggerLines,
      bytes: {
        mode: settings.outputTruncateByteMode,
        headBytes: settings.outputTruncateByteHeadBytes,
        tailBytes: settings.outputTruncateByteTailBytes,
      },
      lines: {
        mode: settings.outputTruncateLineMode,
        headLines: settings.outputTruncateLineHeadLines,
        tailLines: settings.outputTruncateLineTailLines,
      },
    },
    compaction: {
      enabled: settings.compactionEnabled,
      methods: [...new Set(settings.compactionMethods)],
      trigger: compactionTrigger(settings),
      keepTokens: Math.max(0, settings.compactionKeepTokens),
      writeAhead: settings.compactionWriteAhead,
      writeAheadTokens: settings.compactionWriteAheadTokens,
      dropSupersededReads: settings.compactionDropSupersededReads,
      historyPath: settings.compactionHistoryPath,
      retries: settings.compactionRetryCount,
      handoffTimeoutSeconds: settings.compactionHandoffTimeoutSeconds,
      summaryMaxTokens: settings.compactionSummaryMaxTokens,
      soft: {
        outputMaxChars: settings.compactionSoftOutputMaxChars > 0 ? settings.compactionSoftOutputMaxChars : Infinity,
        includeThinking: settings.compactionSoftThinking,
        model: modelRoute(settings.compactionSoftModel),
      },
    },
  }
}

/**
 * Follow this entry's settings. The Loader commits a settings write into the
 * entry's live references without a remount and then announces it on this fiber,
 * so the same references are simply resolved again.
 *
 * The plugin ships its own settings pages, so when a settings service is present
 * it is told not to generate one.
 * @param onSource - receives a thunk of the current config, now and after every write.
 */
export function installBashPlusSettings(
  ctx: Context,
  entry: Config | LiveConfig,
  onSource: (current: () => RuntimeConfig) => void,
): void {
  const current = (): RuntimeConfig => resolveConfig(entry)
  onSource(current)
  ctx.on('loader/volatile-update', () => { onSource(current) })
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.effect(
      () => settingsCtx.settings.configure({ auto: false }, ctx.fiber),
      'tool-plus: own settings pages',
    )
  })
}
