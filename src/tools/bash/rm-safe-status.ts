/**
 * Whether safe `rm` is in force, answered by the shell the tool really uses:
 * a fresh one is started with the current settings and asked what `rm` is.
 * @module @xiaoso/dsh-tool-plus/bash/rm-safe-status
 */
import { existsSync } from 'node:fs'
import type { RuntimeConfig } from '../../config/settings.ts'
import type { RmSafeStatusValue } from '../../rpc/runtime-status.ts'
import { executeBash } from './bash-executor.ts'
import { rmSafeCliPath } from './rm-safe.ts'
import { shellOptions } from './run.ts'

const PROBE_TIMEOUT_MS = 10_000

export async function rmSafeStatus(config: RuntimeConfig, cliPath: string = rmSafeCliPath()): Promise<RmSafeStatusValue> {
  if (!config.rmSafe) return { status: 'disabled' }
  if (!existsSync(cliPath)) return { status: 'failed', reason: 'cli-missing' }
  // An `:async:` key gets a shell of its own, dropped after the run.
  const probe = await executeBash('type -t rm', { ...shellOptions(config), sessionKey: ':async:rm-safe-status', timeout: PROBE_TIMEOUT_MS })
  if (probe.rmSafeInjectionFailed === true) return { status: 'failed', reason: 'snapshot-unavailable' }
  if (probe.exitCode === undefined) return { status: 'injected', verified: false }
  return probe.output.trim() === 'function'
    ? { status: 'injected', verified: true }
    : { status: 'failed', reason: 'runtime-not-effective' }
}
