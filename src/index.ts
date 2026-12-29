/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * The Oh My Pi tool suite for deepseek-harness: bash + read + write + edit +
 * grep + glob (+ optional ast_grep / ast_edit).
 *
 * Composition root only — each tool owns its DSH adapter under
 * `src/tools/<name>/adapter/index.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { provideCompactionSettings } from './compaction/dsh/settings-service.ts'
import { installBashPlusSettings, resolveConfig, type Config, type RuntimeConfig } from './config/settings.ts'
import { bashCallEndpoints } from './host/rpc/bash-calls.ts'
import { bashInitEndpoints } from './host/rpc/bash-init.ts'
import { commandEndpoints } from './host/rpc/commands.ts'
import { compactionEndpoints } from './host/rpc/compaction.ts'
import { officialToolEndpoints } from './host/rpc/official-tools.ts'
import { presetEndpoints } from './host/rpc/presets.ts'
import { installRpcRoute } from './host/rpc/route.ts'
import { runtimeStatusEndpoints } from './host/rpc/runtime-status.ts'
import { listOfficialTools } from './host/official-tool-list.ts'
import { installOfficialToolSwitches } from './host/official-tools.ts'
import { applyPresetAction, listPresetStatuses } from './host/preset-host.ts'
import { ensureInheritableHiddenConsole } from './host/win32-console.ts'
import { TOOL_SECTION_ORDERS } from './tool-section-orders.ts'
import { registerAstEdit } from './tools/ast-edit/adapter/index.ts'
import { registerAstEditSettling } from './tools/ast-edit/adapter/settle.ts'
import { registerAstGrep } from './tools/ast-grep/adapter/index.ts'
import { installBashLifecycle, registerBash } from './tools/bash/adapter/index.ts'
import { ensureCommandsInstalled } from './tools/bash/dsh-cmds-install.ts'
import { sweepStaleSnapshots } from './tools/bash/shell-snapshot.ts'
import { sweepStaleSpillFiles } from './tools/bash/spill.ts'
import { runtimeLogger, setRuntimeLogger } from './tools/shared/logger.ts'
import { installCommandOrder } from './tools/bridge/command-order.ts'
import { installPendingGate } from './tools/bridge/pending-gate.ts'
import { registerEdit } from './tools/edit/adapter/index.ts'
import { registerGlob } from './tools/glob/adapter/index.ts'
import { registerGrep } from './tools/grep/adapter/index.ts'
import { registerRead } from './tools/read/adapter/index.ts'
import { sweepStaleArtifacts } from './tools/shared/artifacts.ts'
import { installBunShim } from './tools/shared/bun-shim.ts'
import { readNativeStatus } from './tools/shared/native-status.ts'
import { registerWrite } from './tools/write/adapter/index.ts'

export const name = 'tool-plus'
export const inject = ['tools', 'systemPrompt', 'shellEnv']

export { Config } from './config/settings.ts'

export function apply(ctx: Context, config: Config = {}): void {
  // OMP tool code (tools/omp) is Bun-origin; provide the Bun global on Node
  // before any tool executes.
  installBunShim()
  let cfg: RuntimeConfig = resolveConfig(config)
  setRuntimeLogger(ctx.logger)

  // Windows: acquire an inheritable hidden console once so GUI-hosted child
  // CLI processes do not flash transient console windows.
  const hostConsole = ensureInheritableHiddenConsole()
  if (hostConsole === 'native-unavailable' || hostConsole === 'alloc-failed') {
    runtimeLogger().warn('host console', { outcome: hostConsole })
  } else {
    runtimeLogger().debug('host console', { outcome: hostConsole })
  }

  // What hosts that were killed left in the temp directory.
  sweepStaleSnapshots()
  sweepStaleSpillFiles()
  sweepStaleArtifacts()

  // Not awaited: a shell that comes before it is done waits for it.
  void ensureCommandsInstalled()

  // Config-sensitive tool surfaces (bash prompt/schema, read hashline mode,
  // edit mode, and optional ast_grep / ast_edit toggles) re-register cleanly
  // on hot config updates after disposing prior registrations.
  let disposeConfigSensitive: Array<() => void> = []
  const registerConfigSensitive = (): void => {
    for (const dispose of disposeConfigSensitive) dispose()
    const registrations: Array<() => void> = [
      registerBash(ctx, () => cfg),
      registerRead(ctx, () => cfg),
      registerEdit(ctx, () => cfg),
    ]
    if (cfg.astGrepEnabled) registrations.push(registerAstGrep(ctx, () => cfg))
    if (cfg.astEditEnabled) registrations.push(registerAstEdit(ctx, () => cfg), registerAstEditSettling(ctx), installPendingGate(ctx))
    disposeConfigSensitive = registrations
  }
  registerConfigSensitive()

  const officialToolsChanged = installOfficialToolSwitches(ctx, () => cfg)

  installBashPlusSettings(ctx, config, (current) => {
    cfg = current()
    registerConfigSensitive()
    officialToolsChanged()
  })

  // The two compaction rows of our presets read these on every use.
  provideCompactionSettings(ctx, () => cfg.compaction)

  // One startup log line identifying the active native addon (or fallback reason).
  {
    const nativeStatus = readNativeStatus()
    if (nativeStatus.status === 'active') {
      runtimeLogger().info(`native addon: ${nativeStatus.packageName}@${nativeStatus.version} (${nativeStatus.binary})`)
    } else {
      runtimeLogger().warn(`native addon: fallback (${nativeStatus.reason})`)
    }
  }

  installRpcRoute(ctx, {
    ...runtimeStatusEndpoints(() => cfg, hostConsole),
    ...bashInitEndpoints(() => cfg.bashInitEnabled),
    ...bashCallEndpoints(() => ctx.get('jobs')),
    ...commandEndpoints(() => cfg),
    ...compactionEndpoints(ctx),
    ...officialToolEndpoints(() => listOfficialTools(ctx)),
    ...presetEndpoints({
      list: () => listPresetStatuses(ctx),
      apply: (id, action) => applyPresetAction(ctx, id, action),
    }),
  })

  installBashLifecycle(ctx)
  installCommandOrder(ctx)

  // Static file tools (description/schema do not vary with hot config).
  registerWrite(ctx, () => cfg)
  registerGrep(ctx, () => cfg)
  registerGlob(ctx, () => cfg)

  ctx.systemPrompt.section({
    name: 'tool:read',
    order: TOOL_SECTION_ORDERS.read,
    text: 'File/directory reads: `read` (directory lists entries).',
  })
  ctx.systemPrompt.section({
    name: 'tool:write',
    order: TOOL_SECTION_ORDERS.write,
    text: 'Create/overwrite: `write`.',
  })
  ctx.systemPrompt.section({
    name: 'tool:edit',
    order: TOOL_SECTION_ORDERS.edit,
    text: 'Surgical edits: `edit`.\n\n<critical>\nNEVER use `sed`|`perl`|`python` via `bash` to issue individual edits; MUST use `edit`.\n</critical>',
  })
  ctx.systemPrompt.section({
    name: 'tool:grep',
    order: TOOL_SECTION_ORDERS.grep,
    text: 'Regex/target search: `grep`, NEVER shell `grep`/`rg`/`awk`.',
  })
  ctx.systemPrompt.section({
    name: 'tool:glob',
    order: TOOL_SECTION_ORDERS.glob,
    text: 'File structure/names: `glob`, NEVER `ls **/*.ext`/`fd`.',
  })
}
