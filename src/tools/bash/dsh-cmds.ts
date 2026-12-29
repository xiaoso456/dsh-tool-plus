/**
 * The standalone multi-call program `dsh-cmds`: which commands it has, and where
 * it is. How shells come by the commands is `dsh-cmds-install.ts`.
 *
 * `dsh-cmds` bundles the 21 POSIX/GNU utilities that are commonly missing on
 * Windows / minimal containers (`zip`, `unzip`/`zipinfo`, `tree`, `gzip`/`gunzip`/`zcat`,
 * `zstd`/`unzstd`/`zstdcat`, `xz`/`unxz`/`xzcat`, `bc`, `envsubst`, `free`,
 * `hexdump`/`hd`, `xxd`, `rev`, `uuidgen`).
 *
 * Design invariants:
 * - Zero coupling to `@oh-my-pi/pi-natives`: `dsh-cmds` is an ordinary native
 *   executable distributed via a single cross-platform npm package
 *   (`@xiaoso/dsh-tool-plus-cmds`, layout `bin/<platform>-<arch>/dsh-cmds(.exe)`),
 *   with zero `postinstall` scripts.
 * - Non-intrusive fallback: a command answers only where nothing else does (plus
 *   Windows `system32/tree.com`, which is not Unix `tree`). Any user-installed
 *   GNU/BSD binary or Command Panel override always takes precedence.
 * @module @xiaoso/dsh-tool-plus/bash/dsh-cmds
 */

import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

/** All 21 commands provided by the `dsh-cmds` multi-call binary (sorted). */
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
  'unzip',
  'unzstd',
  'uuidgen',
  'xxd',
  'xz',
  'xzcat',
  'zcat',
  'zip',
  'zipinfo',
  'zstd',
  'zstdcat',
]

/** Whether the fallback answers for `name`, given the program of that name that the rest of PATH has. */
export function fallbackAnswers(name: string, systemPath: string | undefined): boolean {
  return DSH_CMDS_COMMANDS.includes(name) && (systemPath === undefined || /[\\/]system32[\\/]tree\.com$/i.test(systemPath))
}

interface ResolveDshCmdsOptions {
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
const DSH_CMDS_PACKAGE = '@xiaoso/dsh-tool-plus-cmds'

/** Path of the installed package's manifest, or undefined when the package is not installed. */
function bundledManifest(): string | undefined {
  try {
    return createRequire(import.meta.url).resolve(`${DSH_CMDS_PACKAGE}/package.json`)
  } catch {
    return undefined
  }
}

function resolveFromBundledPackage(platform: NodeJS.Platform, arch: string): string | undefined {
  const manifest = bundledManifest()
  if (manifest === undefined) return undefined
  const candidate = path.join(path.dirname(manifest), 'bin', `${platform}-${arch}`, binaryFilename(platform))
  return isRegularFile(candidate) ? candidate : undefined
}

function bundledVersion(): string | undefined {
  const manifest = bundledManifest()
  try {
    return manifest === undefined ? undefined : (JSON.parse(fs.readFileSync(manifest, 'utf8')) as { version?: string }).version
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

/** What the package brings for this system: its program and its version, each undefined when it is not there. */
export function shippedDshCmds(): { shipped: string | undefined; version: string | undefined } {
  return { shipped: resolveFromBundledPackage(process.platform, process.arch), version: bundledVersion() }
}
