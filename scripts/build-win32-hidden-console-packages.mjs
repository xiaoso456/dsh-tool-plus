#!/usr/bin/env node
/**
 * Assemble the single Windows npm package `@xiaoso/win32-hidden-console` from
 * prebuilt addon artifacts (win32-x64 + win32-arm64).
 *
 * Layout inside the emitted package:
 *   package.json
 *   index.cjs
 *   README.md
 *   bin/<platform>-<arch>/hidden-console.node
 *
 * Nothing here compiles Rust. Pass `--allow-partial` for local single-arch
 * smoke tests; real package assembly refuses an incomplete target set.
 *
 * Usage:
 *   node scripts/build-win32-hidden-console-packages.mjs \
 *     --binaries-dir build/win32-hidden-console-bins \
 *     --out-dir build/win32-hidden-console-npm \
 *     --version 0.1.0
 *
 * Trying it locally on x64:
 *   1. cargo build --release --target x86_64-pc-windows-msvc
 *      --manifest-path crates/win32-hidden-console/Cargo.toml
 *   2. Copy the built win32_hidden_console.dll to
 *      build/win32-hidden-console-bins/win32-x64/hidden-console.node
 *   3. Run this script with --allow-partial
 *   4. Junction build/win32-hidden-console-npm/win32-hidden-console to
 *      node_modules/@xiaoso/win32-hidden-console
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CRATE_DIR = path.join(ROOT, 'crates', 'win32-hidden-console')

export const PACKAGE_NAME = '@xiaoso/win32-hidden-console'
export const PACKAGE_DIR_NAME = 'win32-hidden-console'
const REPO_URL = 'git+https://github.com/xiaoso456/dsh-tool-plus.git'
const HOMEPAGE = 'https://github.com/xiaoso456/dsh-tool-plus#readme'

export const PLATFORMS = [
  { platform: 'win32', arch: 'x64', rustTarget: 'x86_64-pc-windows-msvc', file: 'hidden-console.node' },
  { platform: 'win32', arch: 'arm64', rustTarget: 'aarch64-pc-windows-msvc', file: 'hidden-console.node' },
]

/** Relative path of the native addon for a supported Windows architecture. */
export function addonRelativePath(platform, arch) {
  const target = PLATFORMS.find((entry) => entry.platform === platform && entry.arch === arch)
  if (!target) throw new Error(`unsupported hidden-console target ${platform}-${arch}`)
  return `bin/${target.platform}-${target.arch}/${target.file}`
}

/** Read the helper package version from its Cargo.toml. */
export function readCargoVersion() {
  const cargoToml = fs.readFileSync(path.join(CRATE_DIR, 'Cargo.toml'), 'utf8')
  const match = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)
  if (!match) throw new Error('Could not parse version from crates/win32-hidden-console/Cargo.toml')
  return match[1]
}

/** Manifest for the assembled Windows-only package. */
export function packageManifest(version) {
  return {
    name: PACKAGE_NAME,
    version,
    description: 'Windows-only windowless-console helper for @xiaoso/dsh-tool-plus (AllocConsoleWithOptions with donor fallback)',
    license: 'MIT',
    main: './index.cjs',
    exports: {
      '.': './index.cjs',
      './package.json': './package.json',
    },
    files: ['index.cjs', 'bin', 'README.md'],
    os: ['win32'],
    repository: { type: 'git', url: REPO_URL, directory: 'crates/win32-hidden-console' },
    homepage: HOMEPAGE,
    publishConfig: { access: 'public' },
  }
}

function parseArgs(argv) {
  const options = { allowPartial: false }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--allow-partial') {
      options.allowPartial = true
      continue
    }
    if (!flag.startsWith('--')) throw new Error(`unknown argument: ${flag}`)
    const key = flag.slice(2)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
    options[key] = value
    i++
  }
  return options
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const binariesDir = path.resolve(args['binaries-dir'] ?? 'build/win32-hidden-console-bins')
  const outDir = path.resolve(args['out-dir'] ?? 'build/win32-hidden-console-npm')
  const version = args.version ?? readCargoVersion()
  const pkgDir = path.join(outDir, PACKAGE_DIR_NAME)

  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(pkgDir, { recursive: true })

  const included = []
  const missing = []
  let totalBytes = 0
  for (const target of PLATFORMS) {
    const key = `${target.platform}-${target.arch}`
    const src = path.join(binariesDir, key, target.file)
    if (!fs.existsSync(src)) {
      missing.push(`${key}/${target.file}`)
      continue
    }
    const dest = path.join(pkgDir, addonRelativePath(target.platform, target.arch))
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(src, dest)
    totalBytes += fs.statSync(dest).size
    included.push(key)
  }

  if (missing.length > 0 && !args.allowPartial) {
    throw new Error(`Missing hidden-console binaries under ${binariesDir}: ${missing.join(', ')}`)
  }
  if (included.length === 0) throw new Error(`No hidden-console binaries found under ${binariesDir}`)

  for (const file of ['index.cjs', 'README.md']) {
    fs.copyFileSync(path.join(CRATE_DIR, file), path.join(pkgDir, file))
  }
  fs.writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(packageManifest(version), null, 2)}\n`, 'utf8')

  console.log(
    `Packaged ${PACKAGE_NAME}@${version} (${included.length}/${PLATFORMS.length} targets, ${(totalBytes / 1024).toFixed(2)} KiB raw) -> ${pkgDir}`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
