/**
 * Standalone multi-call CLI (`dsh-cmds`) binary discovery and shell fallback
 * injection.
 *
 * `dsh-cmds` bundles the 18 POSIX/GNU utilities that are commonly missing on
 * Windows / minimal containers (`zip`, `tree`, `gzip`/`gunzip`/`zcat`,
 * `zstd`/`unzstd`/`zstdcat`, `xz`/`unxz`/`xzcat`, `bc`, `envsubst`, `free`,
 * `hexdump`/`hd`, `rev`, `uuidgen`).
 *
 * Design invariants:
 * - Zero coupling to `@oh-my-pi/pi-natives`: `dsh-cmds` is an ordinary native
 *   executable distributed via a single cross-platform npm package
 *   (`@xiaoso/dsh-tool-plus-cmds`, layout `bin/<platform>-<arch>/dsh-cmds(.exe)`),
 *   with zero `postinstall` scripts.
 * - Non-intrusive fallback: shell functions are only defined when `command -v`
 *   finds no existing command (plus Windows `system32/tree.com`, which is not
 *   Unix `tree`). Any user-installed GNU/BSD binary or Command Panel override
 *   always takes precedence.
 * @module @xiaoso/dsh-tool-plus/bash/dsh-cmds
 */

import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shellQuote } from './command-config.ts'

/** All 18 commands provided by the `dsh-cmds` multi-call binary (sorted). */
export const DSH_CMDS_COMMANDS: readonly string[] = [
  'bc',
  'envsubst',
  'free',
  'gunzip',
  'gzip',
  'hd',
  'hexdump',
  'rev',
  'tree',
  'unxz',
  'unzstd',
  'uuidgen',
  'xz',
  'xzcat',
  'zcat',
  'zip',
  'zstd',
  'zstdcat',
]

export interface ResolveDshCmdsOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  arch?: string
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function binaryFilename(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'dsh-cmds.exe' : 'dsh-cmds'
}

/** Single cross-platform npm package bundling all 6 `dsh-cmds` binaries. */
export const DSH_CMDS_PACKAGE = '@xiaoso/dsh-tool-plus-cmds'

/** Relative binary path inside {@link DSH_CMDS_PACKAGE} for a target platform/arch. */
export function dshCmdsBinaryRelativePath(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  return path.posix.join('bin', `${platform}-${arch}`, binaryFilename(platform))
}

function resolveFromBundledPackage(platform: NodeJS.Platform, arch: string): string | undefined {
  try {
    const req = createRequire(import.meta.url)
    const pkgJsonPath = req.resolve(`${DSH_CMDS_PACKAGE}/package.json`)
    const candidate = path.join(path.dirname(pkgJsonPath), 'bin', `${platform}-${arch}`, binaryFilename(platform))
    return isRegularFile(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

function resolveFromLocalCheckout(platform: NodeJS.Platform): string | undefined {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const exe = binaryFilename(platform)
  // Support both bundled `lib/*.mjs` (1 level deep) and source `src/tools/bash/*.ts` (3 levels deep).
  const roots = [path.resolve(here, '..'), path.resolve(here, '../../..')]
  for (const root of roots) {
    for (const profile of ['release', 'debug'] as const) {
      const candidate = path.join(root, 'crates', 'dsh-cmds', 'target', profile, exe)
      if (isRegularFile(candidate)) return candidate
    }
  }
  return undefined
}

let cachedBinary: string | null | undefined

/**
 * Locate the `dsh-cmds` binary in precedence order:
 * 1. `DSH_CMDS_BIN` environment variable (explicit override; empty string disables).
 * 2. Cross-platform package `@xiaoso/dsh-tool-plus-cmds/bin/<platform>-<arch>/dsh-cmds(.exe)`.
 * 3. Local Rust build output `crates/dsh-cmds/target/{release,debug}/dsh-cmds(.exe)`.
 */
export function resolveDshCmdsBinary(options?: ResolveDshCmdsOptions): string | undefined {
  const isDefaultCall = options === undefined
  if (isDefaultCall && cachedBinary !== undefined) {
    return cachedBinary ?? undefined
  }

  const env = options?.env ?? process.env
  const platform = options?.platform ?? process.platform
  const arch = options?.arch ?? process.arch

  let resolved: string | undefined
  if (env.DSH_CMDS_BIN !== undefined) {
    const explicit = env.DSH_CMDS_BIN.trim()
    resolved = explicit.length > 0 && isRegularFile(explicit) ? explicit : undefined
  } else {
    resolved = resolveFromBundledPackage(platform, arch) ?? resolveFromLocalCheckout(platform)
  }

  if (isDefaultCall) cachedBinary = resolved ?? null
  return resolved
}

/** Test seam: clear the cached binary lookup result. */
export function resetDshCmdsCache(): void {
  cachedBinary = undefined
}

/**
 * Render an idempotent bash snippet that registers fallback shell functions
 * for commands missing from the current environment.
 *
 * On Windows, `C:\Windows\System32\tree.com` is treated as missing because it
 * is the legacy DOS directory viewer rather than Unix `tree`. If the user has
 * installed a real Unix `tree` earlier on `PATH`, it is left untouched.
 */
export function renderDshCmdsFallbackSnippet(
  binaryPath: string,
  options?: { platform?: NodeJS.Platform },
): string {
  const platform = options?.platform ?? process.platform
  const normalizedBin = platform === 'win32' ? binaryPath.replace(/\\/g, '/') : binaryPath
  const quotedBin = shellQuote(normalizedBin)

  const lines: string[] = [
    '# dsh-cmds fallback utilities (defined only when absent from shell/PATH)',
  ]

  for (const cmd of DSH_CMDS_COMMANDS) {
    if (cmd === 'tree' && platform === 'win32') {
      lines.push(
        `__dsh_tree_path=$(command -v tree 2>/dev/null || true)`,
        `__dsh_tree_path="\${__dsh_tree_path//\\\\//}"`,
        `case "\${__dsh_tree_path,,}" in ""|*"/system32/tree"|*"/system32/tree.com") tree() { ${quotedBin} tree "$@"; } ;; esac`,
        `unset __dsh_tree_path`,
      )
    } else {
      lines.push(
        `command -v ${cmd} >/dev/null 2>&1 || ${cmd}() { ${quotedBin} ${cmd} "$@"; }`,
      )
    }
  }

  return lines.join('\n')
}

/**
 * Snapshot snippet for `bash-executor.ts`, or `undefined` when no `dsh-cmds`
 * binary is available on this machine.
 */
export function dshCmdsFallbackSnippet(): string | undefined {
  const bin = resolveDshCmdsBinary()
  return bin === undefined ? undefined : renderDshCmdsFallbackSnippet(bin)
}
