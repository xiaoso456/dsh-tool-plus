/**
 * Whether this install has a usable native addon.
 *
 * tool-plus relies directly on the official `@oh-my-pi/pi-natives` package and its
 * per-platform optional dependency (`@oh-my-pi/pi-natives-<platform>-<arch>`). This
 * module reports what is installed, for the settings panel and the startup log.
 * @module @xiaoso/dsh-tool-plus/native-status
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { NativeStatusValue } from '../../rpc/runtime-status.ts'

/** Platforms `@oh-my-pi/pi-natives` publishes a binary for. */
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set([
  'linux-x64',
  'linux-arm64',
  'darwin-arm64',
  'darwin-x64',
  'win32-x64',
  'win32-arm64',
])

/** The per-platform package as found on disk; `binary` is null when it carries no `.node`. */
export interface PlatformPackage {
  name: string
  version: string
  binary: string | null
}

function versionOf(dir: string): string | undefined {
  return (JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: string }).version
}

function piNativesEntry(): string {
  return createRequire(import.meta.url).resolve('@oh-my-pi/pi-natives')
}

function installedVersion(): string | null {
  try {
    return versionOf(path.join(path.dirname(piNativesEntry()), '..')) ?? null
  } catch {
    return null
  }
}

/** Resolve by manifest, not entry: the platform packages are addressed by directory and have no `exports`. */
function findPlatformPackage(tag: string): PlatformPackage | null {
  const name = `@oh-my-pi/pi-natives-${tag}`
  try {
    const dir = path.dirname(createRequire(piNativesEntry()).resolve(`${name}/package.json`))
    const version = versionOf(dir)
    if (version === undefined) return null
    const binary = fs.readdirSync(dir).find(file => file.endsWith('.node'))
    return { name, version, binary: binary === undefined ? null : path.join(dir, binary) }
  } catch {
    return null
  }
}

/** Decide the status from what is installed. */
export function nativeStatusFromFacts(facts: {
  tag: string
  /** Installed `@oh-my-pi/pi-natives` version, null when absent. */
  expected: string | null
  installed: PlatformPackage | null
}): NativeStatusValue {
  const { tag: platformTag, expected, installed } = facts
  if (!SUPPORTED_PLATFORMS.has(platformTag)) return { status: 'fallback', reason: 'platform-unsupported', platformTag }
  if (installed === null) return { status: 'fallback', reason: 'package-missing', platformTag }
  if (installed.version !== expected) return { status: 'fallback', reason: 'version-mismatch', platformTag }
  if (installed.binary === null) return { status: 'fallback', reason: 'binary-missing', platformTag }
  return { status: 'active', platformTag, packageName: installed.name, version: installed.version, binary: installed.binary }
}

export function readNativeStatus(): NativeStatusValue {
  const tag = `${process.platform}-${process.arch}`
  return nativeStatusFromFacts({ tag, expected: installedVersion(), installed: findPlatformPackage(tag) })
}
