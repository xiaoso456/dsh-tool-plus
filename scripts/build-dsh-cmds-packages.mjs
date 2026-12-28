#!/usr/bin/env node
/**
 * Package compiled `dsh-cmds` binaries for all 6 supported targets into a
 * single cross-platform npm package (`@xiaoso/dsh-tool-plus-cmds`) ready for
 * `npm publish`.
 *
 * Layout inside the emitted package:
 *   package.json
 *   index.mjs          # exports `resolveBinary(platform?, arch?)`
 *   README.md
 *   THIRD_PARTY_NOTICES.md
 *   bin/<platform>-<arch>/dsh-cmds(.exe)
 *
 * Zero `postinstall` scripts: every platform binary ships inside the single
 * package and the host resolves `bin/<platform>-<arch>/dsh-cmds(.exe)` at
 * runtime.
 *
 * Usage:
 *   node scripts/build-dsh-cmds-packages.mjs \
 *     --binaries-dir dist/dsh-cmds-bins \
 *     --version 0.1.0 \
 *     --out-dir dist/dsh-cmds-npm
 *
 * Pass `--allow-partial` for local single-platform smoke tests.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

const PACKAGE_NAME = '@xiaoso/dsh-tool-plus-cmds'
const NOTICES = 'THIRD_PARTY_NOTICES.md'
const PACKAGE_DIR_NAME = 'dsh-tool-plus-cmds'
const REPO_URL = 'git+https://github.com/xiaoso456/dsh-tool-plus.git'
const HOMEPAGE = 'https://github.com/xiaoso456/dsh-tool-plus#readme'

const TARGETS = [
  { platform: 'darwin', arch: 'arm64', exe: 'dsh-cmds' },
  { platform: 'darwin', arch: 'x64', exe: 'dsh-cmds' },
  { platform: 'linux', arch: 'arm64', exe: 'dsh-cmds' },
  { platform: 'linux', arch: 'x64', exe: 'dsh-cmds' },
  { platform: 'win32', arch: 'arm64', exe: 'dsh-cmds.exe' },
  { platform: 'win32', arch: 'x64', exe: 'dsh-cmds.exe' },
]

function parseArgs(argv) {
  const out = { allowPartial: false }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--allow-partial') {
      out.allowPartial = true
      continue
    }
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
  const binariesDir = path.resolve(args['binaries-dir'] ?? 'dist/dsh-cmds-bins')
  const version = args.version ?? readCargoVersion()
  const outDir = path.resolve(args['out-dir'] ?? 'dist/dsh-cmds-npm')
  const pkgDir = path.join(outDir, PACKAGE_DIR_NAME)

  fs.rmSync(pkgDir, { recursive: true, force: true })
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true })

  const included = []
  const missing = []
  let totalBytes = 0

  for (const target of TARGETS) {
    const key = `${target.platform}-${target.arch}`
    const srcBin = path.join(binariesDir, key, target.exe)
    if (!fs.existsSync(srcBin)) {
      missing.push(`${key}/${target.exe}`)
      continue
    }
    const destDir = path.join(pkgDir, 'bin', key)
    const destBin = path.join(destDir, target.exe)
    fs.mkdirSync(destDir, { recursive: true })
    fs.copyFileSync(srcBin, destBin)
    if (target.platform !== 'win32') {
      fs.chmodSync(destBin, 0o755)
    }
    totalBytes += fs.statSync(destBin).size
    included.push(key)
  }

  if (missing.length > 0 && !args.allowPartial) {
    throw new Error(`Missing binaries under ${binariesDir}: ${missing.join(', ')}`)
  }
  if (included.length === 0) {
    throw new Error(`No compiled dsh-cmds binaries found under ${binariesDir}`)
  }

  const indexJs = `import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * Resolve the bundled \`dsh-cmds\` executable path for the given platform/arch,
 * or \`undefined\` when this target is not bundled.
 */
export function resolveBinary(platform = process.platform, arch = process.arch) {
  const exe = platform === 'win32' ? 'dsh-cmds.exe' : 'dsh-cmds'
  const candidate = path.join(HERE, 'bin', \`\${platform}-\${arch}\`, exe)
  return fs.existsSync(candidate) ? candidate : undefined
}
`

  const manifest = {
    name: PACKAGE_NAME,
    version,
    description: 'Prebuilt cross-platform dsh-cmds multi-call CLI binaries (18 POSIX/GNU utilities for @xiaoso/dsh-tool-plus)',
    license: 'MIT',
    type: 'module',
    exports: {
      '.': './index.mjs',
      './package.json': './package.json',
    },
    files: ['bin', 'index.mjs', 'README.md', NOTICES],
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

  fs.copyFileSync(path.resolve('crates/dsh-cmds', NOTICES), path.join(pkgDir, NOTICES))
  fs.writeFileSync(path.join(pkgDir, 'index.mjs'), indexJs, 'utf8')
  fs.writeFileSync(path.join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  fs.writeFileSync(
    path.join(pkgDir, 'README.md'),
    `# ${PACKAGE_NAME}\n\nPrebuilt cross-platform \`dsh-cmds\` multi-call CLI binaries (${included.join(', ')}) providing 18 POSIX/GNU fallback utilities for \`@xiaoso/dsh-tool-plus\`.\n`,
    'utf8',
  )

  console.log(
    `Packaged ${PACKAGE_NAME}@${version} (${included.length}/${TARGETS.length} targets, ${(totalBytes / 1024 / 1024).toFixed(2)} MiB raw) -> ${pkgDir}`,
  )
}

main()
