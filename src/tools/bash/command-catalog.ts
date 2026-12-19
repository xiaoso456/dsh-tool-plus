/**
 * Runtime command catalog: what `bash` can actually run right now, and where
 * each name comes from.
 *
 * Everything here is measured, never assumed: the list comes from the same
 * brush-based shell the bash tool runs (`createWarmShell`), so disabled
 * builtins and snapshot overrides are reflected exactly as the tool sees them.
 * Only the *attribution* (bash / OMP / plugin-added) is static — those tables
 * ship with the package, in `builtin-commands.ts`.
 *
 * Cost, measured (Windows, 2026-11-17): `compgen -c` ~0.7s, `compgen -b` ~0ms,
 * `declare -F`/`alias` ~0ms; the per-name `type -t` route would be ~9s for
 * 1337 names, so classification only ever does set arithmetic. Results are
 * cached; the panel's 「重新探测」 and every write invalidate the cache.
 * @module @xiaoso/dsh-tool-plus/bash/command-catalog
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { createWarmShell } from './bash-executor.ts'
import { OMP_BUILTIN_CANDIDATES, builtinOrigin } from './builtin-commands.ts'
import { readCommandSettings, shellQuote, type CommandOverride } from './command-config.ts'
import { defaultInitScriptPath } from './init-script.ts'
import type {
  CommandDebugPayload,
  CommandDebugRunResult,
  CommandDebugValue,
  CommandEnvValue,
  CommandProbeValue,
  CommandResolutionStep,
} from '../shared/browser-rpc-channel.ts'

/** Where one row's code lives, as the panel labels it. */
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
  ompBuiltins: '__TP_O__',
  commands: '__TP_C__',
  path: '__TP_P__',
  functions: '__TP_F__',
  aliases: '__TP_A__',
  end: '__TP_END__',
} as const

const OMP_PROBE_WORDS = OMP_BUILTIN_CANDIDATES.join(' ')

const SCAN_SCRIPT = [
  `printf '%s\\n' '${SECTION.builtins}'`,
  'compgen -b',
  `printf '%s\\n' '${SECTION.ompBuiltins}'`,
  `for __c in ${OMP_PROBE_WORDS}; do [ "$(type -t "$__c" 2>/dev/null)" = "builtin" ] && printf '%s\\n' "$__c"; done`,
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
export function parseScanOutput(output: string): {
  builtins: string[]
  commands: string[]
  functions: string[]
  aliases: string[]
  pathValue?: string
} {
  const sections: Record<string, string[]> = {
    [SECTION.builtins]: [],
    [SECTION.ompBuiltins]: [],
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
    builtins: [...new Set([...(sections[SECTION.builtins] ?? []), ...(sections[SECTION.ompBuiltins] ?? [])])],
    commands: sections[SECTION.commands] ?? [],
    functions: [...new Set([...(sections[SECTION.functions] ?? []), ...aliases])],
    aliases,
    ...(pathLine === undefined ? {} : { pathValue: pathLine }),
  }
}

const WIN32_EXEC_EXTS = ['.exe', '.cmd', '.bat', '.com'] as const

/** Split a shell `$PATH` string into host filesystem directories. */
export function splitPathEntries(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
  if (pathValue.length === 0) return []
  if (platform === 'win32') {
    const sep = pathValue.includes(';') ? ';' : ':'
    return pathValue
      .split(sep)
      .map((dir) => {
        const trimmed = dir.trim()
        // Convert MSYS/Git-Bash `/c/Windows/System32` entries to `C:\Windows\System32`.
        if (sep === ':' && /^\/[a-zA-Z](\/|$)/.test(trimmed)) {
          return `${trimmed[1]!.toUpperCase()}:${trimmed.slice(2).replace(/\//g, '\\')}`
        }
        return trimmed
      })
      .filter((dir) => dir.length > 0)
  }
  return pathValue.split(':').map(dir => dir.trim()).filter(dir => dir.length > 0)
}

/** Enumerate executable command names visible on a shell's live `$PATH`. */
export function scanPathExecutables(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
  const names = new Set<string>()
  for (const dir of splitPathEntries(pathValue, platform)) {
    let entries: string[]
    try {
      entries = fs.readdirSync(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (platform === 'win32') {
        const lower = entry.toLowerCase()
        const matchedExt = WIN32_EXEC_EXTS.find(ext => lower.endsWith(ext))
        if (matchedExt === undefined) continue
        const stem = entry.slice(0, entry.length - matchedExt.length)
        if (stem.length > 0) names.add(stem)
      } else {
        try {
          const stat = fs.statSync(path.join(dir, entry))
          if (stat.isFile() && (stat.mode & 0o111) !== 0) names.add(entry)
        } catch {
          // broken symlink or unreadable entry
        }
      }
    }
  }
  return [...names]
}

/** Whether PATH carries a binary with this name (Windows extensions included). */
export function systemPathOf(name: string, pathValue?: string): string | undefined {
  const exts = process.platform === 'win32' ? [...WIN32_EXEC_EXTS, ''] : ['']
  const raw = pathValue ?? process.env.PATH ?? process.env.Path ?? ''
  for (const dir of splitPathEntries(raw)) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch {
        // not here
      }
    }
  }
  return undefined
}

/** Turn one raw scan plus the user's overrides into panel rows. */
export function buildCatalog(
  raw: ReturnType<typeof parseScanOutput>,
  overrides: Record<string, CommandOverride>,
  system: (name: string) => string | undefined = systemPathOf,
): Omit<CommandCatalog, 'scanMs' | 'scannedAt'> {
  const builtins = new Set(raw.builtins)
  const functions = new Set(raw.functions)
  const byName = new Map<string, CommandEntry>()

  for (const name of builtins) {
    const override = overrides[name]
    const sys = system(name)
    if (override?.mode === 'custom' && override.path !== undefined) {
      byName.set(name, { name, origin: 'custom', active: 'custom', customPath: override.path, ...(sys === undefined ? {} : { systemPath: sys }) })
    } else if (override?.mode === 'system') {
      byName.set(name, { name, origin: 'sys', active: 'system', ...(sys === undefined ? {} : { systemPath: sys }) })
    } else {
      byName.set(name, { name, origin: builtinOrigin(name), active: 'builtin', ...(sys === undefined ? {} : { systemPath: sys }) })
    }
  }

  for (const name of raw.commands) {
    if (byName.has(name) || functions.has(name)) continue
    byName.set(name, { name, origin: 'sys', active: 'path' })
  }

  for (const name of functions) {
    if (byName.has(name)) continue
    const override = overrides[name]
    const isPluginAdded = builtinOrigin(name) === 'new'
    const sys = isPluginAdded ? system(name) : undefined
    if (override?.mode === 'custom' && override.path !== undefined) {
      byName.set(name, { name, origin: 'custom', active: 'custom', customPath: override.path, ...(sys === undefined ? {} : { systemPath: sys }) })
    } else if (isPluginAdded && override?.mode === 'system') {
      byName.set(name, { name, origin: 'sys', active: 'system', ...(sys === undefined ? {} : { systemPath: sys }) })
    } else if (isPluginAdded) {
      byName.set(name, { name, origin: 'new', active: 'builtin', ...(sys === undefined ? {} : { systemPath: sys }) })
    } else {
      byName.set(name, { name, origin: 'fn', active: 'function' })
    }
  }

  // Overrides for names the shell did not report (e.g. a custom name whose
  // function failed to load) still deserve a row: that is the state the user
  // must be able to fix.
  for (const [name, override] of Object.entries(overrides)) {
    if (byName.has(name)) continue
    if (override.mode === 'custom' && override.path !== undefined) {
      byName.set(name, { name, origin: 'custom', active: 'custom', customPath: override.path })
    } else if (override.mode === 'system') {
      byName.set(name, { name, origin: 'sys', active: 'system' })
    }
  }

  const entries = [...byName.values()].sort((a, b) => {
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

/** Cached scan; invalidated by every write and by the panel's refresh button. */
let cached: CommandCatalog | undefined
const CACHE_TTL_MS = 60_000

/** Drop the cached scan (called after a write and by `command/rescan`). */
export function invalidateCommandCatalog(): void {
  cached = undefined
}

/**
 * Collect one shell's worth of output, then drop the shell. A fresh shell
 * (rather than the tool's session shells) keeps the scan read-only and
 * independent of whatever a session has done to its own shell.
 */
async function runScript(command: string, timeoutMs: number): Promise<string> {
  const shell = await createWarmShell({ snapshotEnabled: true, initScriptEnabled: true, initScriptPath: undefined })
  if (shell === null) throw new Error('无法创建用于探测的 shell（初始化失败）')
  let output = ''
  try {
    const result = await shell.run(
      { command, cwd: process.cwd(), env: {}, timeoutMs },
      (_error: unknown, chunk: string) => { output += chunk },
    )
    if (result.timedOut) throw new Error('探测超时')
    if (result.exitCode !== 0 && output.trim().length === 0) throw new Error('探测脚本没有输出（exit ' + String(result.exitCode) + '）')
  } finally {
    void shell.abort().catch(() => undefined)
  }
  return output
}

/**
 * Scan the current shell state.
 * @param force - ignore the 60s cache (the panel's 「重新探测」).
 */
export async function scanCommands(force = false): Promise<CommandCatalog> {
  if (!force && cached !== undefined && Date.now() - cached.scannedAt < CACHE_TTL_MS) return cached
  const started = Date.now()
  const output = await runScript(SCAN_SCRIPT, 30_000)
  const parsed = parseScanOutput(output)
  const effectivePath = parsed.pathValue ?? process.env.PATH ?? process.env.Path ?? ''
  const mergedCommands = [...new Set([...parsed.commands, ...scanPathExecutables(effectivePath)])]
  const settings = readCommandSettings()
  const catalog = {
    ...buildCatalog(
      { ...parsed, commands: mergedCommands },
      settings.commands,
      (name) => systemPathOf(name, effectivePath),
    ),
    scanMs: Date.now() - started,
    scannedAt: Date.now(),
  }
  cached = catalog
  return catalog
}

const PROBE_MARK = {
  typeAll: '__TP_T__',
  resolved: '__TP_V__',
  version: '__TP_X__',
  code: '__TP_C__',
  end: '__TP_END__',
} as const

const COMMAND_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/
const DEBUG_TIMEOUT_MS = 10_000
const DEBUG_MAX_OUTPUT_BYTES = 64 * 1024

/** The probe script for one name; `--version` is best-effort and capped. */
export function probeScript(name: string): string {
  const quoted = shellQuote(name)
  return [
    `printf '%s\\n' '${PROBE_MARK.typeAll}'`,
    `type -a ${quoted} 2>&1 || true`,
    `printf '%s\\n' '${PROBE_MARK.resolved}'`,
    `command -v ${quoted} 2>&1 || true`,
    `printf '%s\\n' '${PROBE_MARK.version}'`,
    `${quoted} --version 2>&1 | head -3; printf '\\n${PROBE_MARK.code}%s\\n' "\${PIPESTATUS[0]:-$?}"`,
    `printf '%s\\n' '${PROBE_MARK.end}'`,
  ].join('\n')
}

function classifyResolutionLine(line: string, index: number): CommandResolutionStep {
  let kind: CommandResolutionStep['kind'] = 'other'
  if (/\bis a shell builtin\b/i.test(line)) kind = 'builtin'
  else if (/\bis aliased to\b/i.test(line)) kind = 'alias'
  else if (/\bis a function\b/i.test(line)) kind = 'function'
  else if (/\bis a shell keyword\b/i.test(line)) kind = 'keyword'
  else if (/\bis\s+([A-Za-z]:[\\/]|\/)/.test(line)) kind = 'file'
  return { kind, detail: line, active: index === 0 }
}

/**
 * Group multi-line bash function definitions emitted by `type -a`
 * (`name is a function` + `name () { ... }`) into a single resolution step.
 */
function groupTypeAllLines(typeLines: string[]): CommandResolutionStep[] {
  const steps: CommandResolutionStep[] = []
  let i = 0
  while (i < typeLines.length) {
    const line = typeLines[i]!
    const step = classifyResolutionLine(line, steps.length)
    i += 1

    if (step.kind === 'function' && i < typeLines.length && /\(\)\s*$/.test(typeLines[i]!.trim())) {
      i += 1 // consume `name ()`
      const bodyLines: string[] = []
      if (i < typeLines.length && typeLines[i]!.trim() === '{') {
        let depth = 0
        while (i < typeLines.length) {
          const cur = typeLines[i]!
          const trimmed = cur.trim()
          for (const ch of trimmed) {
            if (ch === '{') depth += 1
            else if (ch === '}') depth -= 1
          }
          i += 1
          if (trimmed !== '{' && trimmed !== '}') {
            bodyLines.push(trimmed)
          }
          if (depth <= 0) break
        }
      }
      if (bodyLines.length === 1) {
        step.detail = `${line} → ${bodyLines[0]}`
      } else if (bodyLines.length > 1) {
        step.detail = `${line} { ${bodyLines.join('; ')} }`
      }
    }

    steps.push(step)
  }
  return steps
}

/** Parse structured probe output into resolution chain, resolved identity, and version lines. */
export function parseProbeOutput(output: string, durationMs: number): CommandProbeValue {
  const sections: Record<string, string[]> = {
    [PROBE_MARK.typeAll]: [],
    [PROBE_MARK.resolved]: [],
    [PROBE_MARK.version]: [],
  }
  let current: string[] | undefined
  let versionExitCode: number | null = null
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line === PROBE_MARK.end) break
    if (line.startsWith(PROBE_MARK.code)) {
      const parsed = Number.parseInt(line.slice(PROBE_MARK.code.length), 10)
      if (!Number.isNaN(parsed)) versionExitCode = parsed
      continue
    }
    if (line in sections) {
      current = sections[line]
      continue
    }
    if (current !== undefined && line.trim().length > 0) current.push(line)
  }
  const typeLines = sections[PROBE_MARK.typeAll] ?? []
  const resolvedLines = sections[PROBE_MARK.resolved] ?? []
  const versionLines = sections[PROBE_MARK.version] ?? []
  const resolutions = groupTypeAllLines(typeLines)
  return {
    lines: [...typeLines, ...resolvedLines, ...versionLines],
    resolutions,
    resolved: resolvedLines[0] ?? '',
    versionLines,
    versionExitCode,
    durationMs,
  }
}

/** Run the probe for one name and return structured resolution + version info. */
export async function probeCommand(name: string): Promise<CommandProbeValue> {
  if (!COMMAND_NAME_RE.test(name)) throw new Error('命令名不合法')
  const started = Date.now()
  const output = await runScript(probeScript(name), 15_000)
  return parseProbeOutput(output, Date.now() - started)
}

async function execDebugCommand(command: string): Promise<CommandDebugRunResult> {
  const shell = await createWarmShell({ snapshotEnabled: true, initScriptEnabled: true, initScriptPath: undefined })
  if (shell === null) throw new Error('无法创建用于调试的 shell（初始化失败）')
  let output = ''
  let truncated = false
  const started = Date.now()
  try {
    const result = await shell.run(
      { command, cwd: process.cwd(), env: {}, timeoutMs: DEBUG_TIMEOUT_MS },
      (_error: unknown, chunk: string) => {
        if (truncated || typeof chunk !== 'string') return
        if (output.length + chunk.length > DEBUG_MAX_OUTPUT_BYTES) {
          output += chunk.slice(0, Math.max(0, DEBUG_MAX_OUTPUT_BYTES - output.length))
          truncated = true
        } else {
          output += chunk
        }
      },
    )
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

function wrapWithStdin(command: string, stdin?: string): string {
  if (stdin === undefined || stdin.length === 0) return command
  const b64 = Buffer.from(stdin, 'utf8').toString('base64')
  return `printf '%s' ${shellQuote(b64)} | base64 -d | (${command})`
}

/** Run one command (with optional args/stdin and optional system comparison) or a raw pipeline script. */
export async function debugCommand(payload: CommandDebugPayload): Promise<CommandDebugValue> {
  if (typeof payload.script === 'string') {
    const trimmed = payload.script.trim()
    if (trimmed.length === 0) throw new Error('请输入要执行的命令')
    const primary = await execDebugCommand(wrapWithStdin(trimmed, payload.stdin))
    return { primary }
  }
  const name = payload.name?.trim() ?? ''
  if (!COMMAND_NAME_RE.test(name)) throw new Error('命令名不合法')
  const argsText = payload.args?.trim() ?? ''
  const primaryCmd = argsText.length > 0 ? `${shellQuote(name)} ${argsText}` : shellQuote(name)
  const primary = await execDebugCommand(wrapWithStdin(primaryCmd, payload.stdin))
  if (payload.compareWithSystem === true && typeof payload.systemPath === 'string' && payload.systemPath.trim().length > 0) {
    const sysPath = payload.systemPath.trim()
    const sysCmd = argsText.length > 0 ? `${shellQuote(sysPath)} ${argsText}` : shellQuote(sysPath)
    const systemCompare = await execDebugCommand(wrapWithStdin(sysCmd, payload.stdin))
    return { primary, systemCompare }
  }
  return { primary }
}

const OMP_DISABLE_ENV_KEYS = [
  'PI_DISABLE_UUTILS_BUILTINS',
  'PI_DISABLE_UUTILS_DESTRUCTIVE',
  'PI_DISABLE_RM_BUILTIN',
  'PI_DISABLE_MV_BUILTIN',
] as const

/** Inspect the live omp-shell PATH, active command overrides, init script, and OMP disable flags. */
export async function inspectShellEnv(): Promise<CommandEnvValue> {
  let rawPath = process.env.PATH ?? process.env.Path ?? ''
  try {
    const out = await runScript("printf '%s\\n' \"$PATH\"", 10_000)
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
    initScriptEnabled: true,
    initScriptPath,
    initScriptExists,
    disabledOmpFlags,
  }
}
