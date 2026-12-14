#!/usr/bin/env node
/**
 * Package one or more compiled `dsh-cmds` binaries into platform-specific npm
 * packages (`@xiaoso/dsh-cmds-<platform>-<arch>`) ready for `npm publish`.
 *
 * Zero `postinstall` scripts: npm/pnpm/bun install the matching optional
 * dependency natively using the standard `os` + `cpu` fields.
 *
 * Usage:
 *   node scripts/build-dsh-cmds-packages.mjs \
 *     --platform win32 --arch x64 \
 *     --binary crates/dsh-cmds/target/release/dsh-cmds.exe \
 *     --version 0.1.0 \
 *     --out-dir dist/dsh-cmds-npm
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

const REPO_URL = 'git+https://github.com/xiaoso456/dsh-tool-plus.git'
const HOMEPAGE = 'https://github.com/xiaoso456/dsh-tool-plus#readme'
const SUPPORTED_PLATFORMS = new Set(['darwin', 'linux', 'win32'])
const SUPPORTED_ARCHS = new Set(['arm64', 'x64'])

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (!flag.startsWith('--')) continue
    const key = flag.slice(2)
    const val = argv[i + 1]
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for --${key}`)
    }
    out[key] = val
    i++
  }
  return out
}

function readCargoVersion() {
  const cargoToml = fs.readFileSync(path.resolve('crates/dsh-cmds/Cargo.toml'), 'utf8')
  const match = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)
  if (!match) throw new Error('Could not parse version from crates/dsh-cmds/Cargo.toml')
  return match[1]
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const platform = args.platform
  const arch = args.arch
  const binary = args.binary
  const version = args.version ?? readCargoVersion()
  const outDir = path.resolve(args['out-dir'] ?? 'dist/dsh-cmds-npm')

  if (!SUPPORTED_PLATFORMS.has(platform)) {
    throw new Error(`Unsupported --platform "${platform}" (expected darwin|linux|win32)`)
  }
  if (!SUPPORTED_ARCHS.has(arch)) {
    throw new Error(`Unsupported --arch "${arch}" (expected arm64|x64)`)
  }
  if (!binary || !fs.existsSync(binary)) {
    throw new Error(`Compiled binary not found: ${binary ?? '(missing --binary)'}`)
  }

  const pkgName = `@xiaoso/dsh-cmds-${platform}-${arch}`
  const exeName = platform === 'win32' ? 'dsh-cmds.exe' : 'dsh-cmds'
  const pkgDir = path.join(outDir, `dsh-cmds-${platform}-${arch}`)
  const binDir = path.join(pkgDir, 'bin')

  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(binDir, { recursive: true })

  const destBin = path.join(binDir, exeName)
  fs.copyFileSync(binary, destBin)
  if (platform !== 'win32') {
    fs.chmodSync(destBin, 0o755)
  }

  const manifest = {
    name: pkgName,
    version,
    description: `Prebuilt dsh-cmds multi-call CLI binary for ${platform}-${arch} (18 POSIX/GNU utilities for @xiaoso/dsh-tool-plus)`,
    license: 'MIT',
    os: [platform],
    cpu: [arch],
    files: [`bin/${exeName}`, 'README.md'],
    bin: {
      'dsh-cmds': `bin/${exeName}`,
    },
    repository: {
      type: 'git',
      url: REPO_URL,
      directory: 'crates/dsh-cmds',
    },
    homepage: HOMEPAGE,
    publishConfig: {
      access: 'public',
    },
  }

  fs.writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(
    path.join(pkgDir, 'README.md'),
    `# ${pkgName}\n\nPrebuilt \`dsh-cmds\` multi-call binary for \`${platform}-${arch}\`.\nInstalled automatically as an optional dependency of \`@xiaoso/dsh-tool-plus\`.\n`,
    'utf8',
  )

  const size = fs.statSync(destBin).size
  console.log(`Packaged ${pkgName}@${version} -> ${pkgDir} (${(size / 1024 / 1024).toFixed(2)} MiB)`)
}

main()
