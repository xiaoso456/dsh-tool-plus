/**
 * How the plugin's compaction settings reach the two rows our presets mount.
 *
 * The plugin runs once per host and owns the settings; the compaction engine and
 * the pruner run inside each preset. They read this service on every use, so a
 * saved setting counts from the next compaction on, in open sessions too.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/settings-service
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CompactionConfig } from '../../config/settings.ts'

const SERVICE = 'toolPlusCompaction'

interface CompactionSettings {
  current(): CompactionConfig
}

export function provideCompactionSettings(ctx: Context, current: () => CompactionConfig): void {
  ctx.provide(SERVICE, { current } satisfies CompactionSettings)
}

/** The settings while our compaction is on. Undefined leaves everything to the official code. */
export function activeCompaction(ctx: Context): CompactionConfig | undefined {
  const config = (ctx.get(SERVICE) as CompactionSettings | undefined)?.current()
  return config !== undefined && config.enabled && config.methods.length > 0 ? config : undefined
}
