/**
 * Runtime command catalog: what `bash` can actually run right now, and where
 * each name comes from.
 *
 * Everything here is measured, never assumed: the list comes from the same
 * brush-based shell the bash tool runs, built from the same live settings, so
 * the init script, overrides and safe `rm` are reflected as the tool sees them.
 * The native package itself says which names it adds to bash's own builtins.
 *
 * Cost, measured (Windows, 2026-11-17): `compgen -c` ~0.7s, `compgen -b` ~0ms,
 * `declare -F`/`alias` ~0ms; the per-name `type -t` route would be ~9s for
 * 1337 names, so classification only ever does set arithmetic. Results are
 * cached; the panel's 「重新探测」 and every write invalidate the cache.
 * @module @xiaoso/dsh-tool-plus/bash/command-catalog
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { shellBuiltins } from '@oh-my-pi/pi-natives'
import type { RuntimeConfig } from '../../config/settings.ts'
import { createStartedShell } from './bash-executor.ts'
import { readCommandSettings, type CommandOverride } from './command-config.ts'
import { DSH_CMDS_COMMANDS, fallbackAnswers } from './dsh-cmds.ts'
import { ensureCommandsInstalled } from './dsh-cmds-install.ts'
import { quoteShellArg } from './shell-quote.ts'
import { DEFAULT_INIT_FUNCTIONS, defaultInitScriptPath } from './init-script.ts'
import { readPathPrograms, splitPathEntries } from './path-programs.ts'
import { shellOptions } from './run.ts'
import {
  isCommandName,
  type CommandDebugPayload,
  type CommandDebugRunResult,
  type CommandDebugValue,
  type CommandEnvValue,
} from '../../rpc/commands.ts'

/** Where a command comes from without the user's choice; `custom` exists only because of one. */
export type CommandOrigin = 'new' | 'omp' | 'bash' | 'sys' | 'fn' | 'custom'

/** What actually wins for this name right now. */
export type CommandActive = 'builtin' | 'system' | 'function' | 'custom' | 'path'

/** One row of the panel. */
export interface CommandEntry {
  name: string
  origin: CommandOrigin
  active: CommandActive
  /** System executable of the same name, when one exists. */
  systemPath?: string
  /** Absolute path of the user's executable for a `custom` choice. */
  customPath?: string
}

/** One full scan. */
export interface CommandCatalog {
  entries: CommandEntry[]
  counts: { builtin: number; system: number; function: number; custom: number; total: number }
  /** Milliseconds the scan itself took. */
  scanMs: number
  scannedAt: number
}

const SECTION = {
  builtins: '__TP_B__',
  disabled: '__TP_D__',
  commands: '__TP_C__',
  path: '__TP_P__',
  functions: '__TP_F__',
  aliases: '__TP_A__',
  end: '__TP_END__',
} as const

const SCAN_SCRIPT = [
  `printf '%s\\n' '${SECTION.builtins}'`,
  'compgen -b',
  `printf '%s\\n' '${SECTION.disabled}'`,
  "enable -n | cut -d' ' -f3",
  `printf '%s\\n' '${SECTION.commands}'`,
  'compgen -c 2>/dev/null | sort -u',
  `printf '%s\\n' '${SECTION.path}'`,
  'printf \'%s\\n\' "$PATH"',
  `printf '%s\\n' '${SECTION.functions}'`,
  "declare -F 2>/dev/null | cut -d' ' -f3",
  `printf '%s\\n' '${SECTION.aliases}'`,
  'alias 2>/dev/null',
  `printf '%s\\n' '${SECTION.end}'`,
].join('\n')

/** Split the marker-delimited output into its lists plus the shell's live `$PATH`. */
function parseScanOutput(output: string): {
  builtins: string[]
  disabled: string[]
  commands: string[]
  functions: string[]
  pathValue?: string
} {
  const sections: Record<string, string[]> = {
    [SECTION.builtins]: [],
    [SECTION.disabled]: [],
    [SECTION.commands]: [],
    [SECTION.path]: [],
    [SECTION.functions]: [],
    [SECTION.aliases]: [],
  }
  let current: string[] | undefined
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === SECTION.end) break
    if (line in sections) {
      current = sections[line]
      continue
    }
    if (current !== undefined && line.length > 0) current.push(line)
  }
  const aliases = sections[SECTION.aliases]
    .map(line => line.replace(/^alias\s+/, '').split('=', 1)[0] ?? '')
    .filter(name => name.length > 0)
  const pathLine = sections[SECTION.path][0]
  return {
    builtins: sections[SECTION.builtins] ?? [],
    disabled: sections[SECTION.disabled] ?? [],
    commands: sections[SECTION.commands] ?? [],
    functions: [...new Set([...(sections[SECTION.functions] ?? []), ...aliases])],
    ...(pathLine === undefined ? {} : { pathValue: pathLine }),
  }
}

/** Turn one raw scan plus the user's overrides into panel rows. */
export function buildCatalog(
  raw: { builtins: readonly string[]; disabled: readonly string[]; commands: readonly string[]; functions: readonly string[] },
  overrides: Readonly<Record<string, CommandOverride>>,
  system: (name: string) => string | undefined,
): Omit<CommandCatalog, 'scanMs' | 'scannedAt'> {
  const omp = new Set(shellBuiltins())
  const builtins = new Set([...raw.builtins, ...omp])
  const disabled = new Set(raw.disabled)
  // Those only pass a call on: what answers is still the program of that name.
  const functions = new Set(raw.functions.filter(name => !DEFAULT_INIT_FUNCTIONS.includes(name)))
  const known = new Set(raw.commands)
  // A function comes before PATH, so one of such a name is the user's; only `tree` gets one from this plugin.
  const bundled = new Set(DSH_CMDS_COMMANDS.filter(name =>
    known.has(name) && fallbackAnswers(name, system(name)) && (name === 'tree' || !functions.has(name))))

  /** A choice is itself a shell function or a disabled builtin, so a chosen name is read past what it did to the shell. */
  const originOf = (name: string, chosen: boolean, systemPath: string | undefined): CommandOrigin => {
    if (builtins.has(name) || (chosen && disabled.has(name))) return omp.has(name) ? 'omp' : 'bash'
    if (chosen) return fallbackAnswers(name, systemPath) ? 'new' : systemPath === undefined ? 'custom' : 'sys'
    return bundled.has(name) ? 'new' : functions.has(name) ? 'fn' : 'sys'
  }

  const entryOf = (name: string): CommandEntry => {
    const override = overrides[name]
    // The program of the same name that this row hides, or picks.
    const systemPath = override !== undefined || builtins.has(name) || bundled.has(name) ? system(name) : undefined
    const origin = originOf(name, override !== undefined, systemPath)
    const twin = systemPath === undefined ? {} : { systemPath }
    if (override?.mode === 'custom' && override.path !== undefined) return { name, origin, active: 'custom', customPath: override.path, ...twin }
    if (override?.mode === 'system') return { name, origin, active: 'system', ...twin }
    return { name, origin, active: origin === 'fn' ? 'function' : origin === 'sys' ? 'path' : 'builtin', ...twin }
  }

  // Overrides are listed even for names the shell does not report: a choice
  // that failed to load is exactly the state the user must be able to fix.
  const names = new Set([...builtins, ...functions, ...raw.commands, ...Object.keys(overrides)])
  const entries = [...names].map(entryOf).sort((a, b) => {
    const order: CommandOrigin[] = ['custom', 'new', 'omp', 'bash', 'fn', 'sys']
    const delta = order.indexOf(a.origin) - order.indexOf(b.origin)
    return delta !== 0 ? delta : a.name.localeCompare(b.name)
  })
  const counts = {
    builtin: entries.filter(entry => entry.origin === 'new' || entry.origin === 'omp' || entry.origin === 'bash').length,
    system: entries.filter(entry => entry.origin === 'sys').length,
    function: entries.filter(entry => entry.origin === 'fn').length,
    custom: entries.filter(entry => entry.origin === 'custom').length,
    total: entries.length,
  }
  return { entries, counts }
}

/** Cached scan; invalidated by every write, a settings change and the panel's refresh button. */
let cached: { shell: string; catalog: CommandCatalog } | undefined
const CACHE_TTL_MS = 60_000

/** Drop the cached scan (called after a write and by `command/rescan`). */
export function invalidateCommandCatalog(): void {
  cached = undefined
}

/**
 * Run one command in a shell of its own and drop the shell: the panel must see
 * what a new tool shell sees, not what some session has done to its own.
 * @param maxOutput - stop collecting past this many characters.
 */
async function runInFreshShell(
  config: RuntimeConfig,
  command: string,
  { timeoutMs, maxOutput = Infinity }: { timeoutMs: number; maxOutput?: number },
): Promise<CommandDebugRunResult> {
  const shell = await createStartedShell(shellOptions(config))
  if (shell === null) throw new Error('无法创建 shell（初始化失败）')
  let output = ''
  let truncated = false
  const started = Date.now()
  try {
    const result = await shell.run({ command, cwd: process.cwd(), env: {}, timeoutMs }, (_error: unknown, chunk: string) => {
      if (truncated || typeof chunk !== 'string') return
      truncated = output.length + chunk.length > maxOutput
      output = truncated ? (output + chunk).slice(0, maxOutput) : output + chunk
    })
    return {
      output,
      exitCode: result.exitCode ?? null,
      durationMs: Date.now() - started,
      truncated,
      timedOut: result.timedOut === true,
    }
  } finally {
    void shell.abort().catch(() => undefined)
  }
}

/** Run one of this module's own scripts, which always print something. */
async function runScript(config: RuntimeConfig, command: string, timeoutMs: number): Promise<string> {
  const { output, exitCode, timedOut } = await runInFreshShell(config, command, { timeoutMs })
  if (timedOut) throw new Error('探测超时')
  if (exitCode !== 0 && output.trim().length === 0) throw new Error(`探测脚本没有输出（exit ${exitCode}）`)
  return output
}

/**
 * Scan the current shell state.
 * @param force - ignore the 60s cache (the panel's 「重新探测」).
 */
export async function scanCommands(config: RuntimeConfig, force = false): Promise<CommandCatalog> {
  const shell = JSON.stringify(shellOptions(config))
  if (!force && cached?.shell === shell && Date.now() - cached.catalog.scannedAt < CACHE_TTL_MS) return cached.catalog
  const started = Date.now()
  const parsed = parseScanOutput(await runScript(config, SCAN_SCRIPT, 30_000))
  // The plugin's own programs are on that PATH too; they are no answer to what the system has.
  const own = await ensureCommandsInstalled()
  const directories = splitPathEntries(parsed.pathValue ?? process.env.PATH ?? process.env.Path ?? '')
  const isOwn = (dir: string): boolean => own !== undefined && path.resolve(dir) === path.resolve(own)
  const [programs, bundled] = await Promise.all([
    readPathPrograms(directories.filter(dir => !isOwn(dir))),
    readPathPrograms(directories.filter(isOwn)),
  ])
  const commands = [...new Set([...parsed.commands, ...programs.names, ...bundled.names])]
  const catalog = {
    ...buildCatalog({ ...parsed, commands }, readCommandSettings().commands, programs.find),
    scanMs: Date.now() - started,
    scannedAt: Date.now(),
  }
  cached = { shell, catalog }
  return catalog
}

const DEBUG_TIMEOUT_MS = 10_000
const DEBUG_MAX_OUTPUT_BYTES = 64 * 1024

/** Run a command line, and again with one of its commands answered by another program if asked to. */
export async function debugCommand(config: RuntimeConfig, payload: CommandDebugPayload): Promise<CommandDebugValue> {
  const run = (command: string): Promise<CommandDebugRunResult> =>
    runInFreshShell(config, command, { timeoutMs: DEBUG_TIMEOUT_MS, maxOutput: DEBUG_MAX_OUTPUT_BYTES })
  const { script, compareWith } = payload
  if (compareWith === undefined) return { primary: await run(script) }
  if (!isCommandName(compareWith.name)) throw new Error('命令名不合法')
  // A function comes before a builtin, so the line itself can stay as it was typed.
  // Not `name() {`, which an alias of the user's of that name would break.
  const standIn = `function ${compareWith.name} { ${quoteShellArg(compareWith.path)} "$@"; }`
  return { primary: await run(script), systemCompare: await run(`${standIn}\n${script}`) }
}

const OMP_DISABLE_ENV_KEYS = [
  'PI_DISABLE_UUTILS_BUILTINS',
  'PI_DISABLE_UUTILS_DESTRUCTIVE',
  'PI_DISABLE_RM_BUILTIN',
  'PI_DISABLE_MV_BUILTIN',
] as const

/** Inspect the live omp-shell PATH, active command overrides, init script, and OMP disable flags. */
export async function inspectShellEnv(config: RuntimeConfig): Promise<CommandEnvValue> {
  let rawPath = process.env.PATH ?? process.env.Path ?? ''
  try {
    const out = await runScript(config, "printf '%s\\n' \"$PATH\"", 10_000)
    const first = out.split(/\r?\n/).find(line => line.trim().length > 0)
    if (first !== undefined) rawPath = first.trim()
  } catch {
    // Fallback to host PATH when shell probe fails.
  }
  const pathEntries = splitPathEntries(rawPath)
  const settings = readCommandSettings()
  const overrides = Object.entries(settings.commands)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, ov]) => ({
      name,
      mode: ov.mode,
      ...(ov.path === undefined ? {} : { path: ov.path }),
    }))
  const initScriptPath = defaultInitScriptPath()
  const initScriptExists = fs.existsSync(initScriptPath)
  const disabledOmpFlags: Array<{ key: string; value: string }> = []
  for (const key of OMP_DISABLE_ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined && value.length > 0) disabledOmpFlags.push({ key, value })
  }
  return {
    pathEntries,
    overrides,
    initScriptEnabled: config.bashInitEnabled,
    initScriptPath,
    initScriptExists,
    disabledOmpFlags,
  }
}
