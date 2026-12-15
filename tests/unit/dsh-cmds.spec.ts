import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { closeSessionShells, executeBash } from '../../src/tools/bash/bash-executor.ts'
import {
  DSH_CMDS_COMMANDS,
  DSH_CMDS_PACKAGE,
  dshCmdsBinaryRelativePath,
  renderDshCmdsFallbackSnippet,
  resetDshCmdsCache,
  resolveDshCmdsBinary,
} from '../../src/tools/bash/dsh-cmds.ts'

describe('dsh-cmds module', () => {
  afterEach(() => {
    resetDshCmdsCache()
  })

  it('lists all 18 extracted commands in sorted order', () => {
    expect(DSH_CMDS_COMMANDS).toHaveLength(18)
    expect([...DSH_CMDS_COMMANDS]).toEqual([...DSH_CMDS_COMMANDS].sort())
    expect(DSH_CMDS_COMMANDS).toContain('tree')
    expect(DSH_CMDS_COMMANDS).toContain('zip')
    expect(DSH_CMDS_COMMANDS).toContain('bc')
    expect(DSH_CMDS_COMMANDS).toContain('zstd')
    expect(DSH_CMDS_COMMANDS).toContain('xz')
    expect(DSH_CMDS_COMMANDS).not.toContain('strings')
  })

  it('computes single-package binary paths for all target platforms', () => {
    expect(DSH_CMDS_PACKAGE).toBe('@xiaoso/dsh-tool-plus-cmds')
    expect(dshCmdsBinaryRelativePath('win32', 'x64')).toBe('bin/win32-x64/dsh-cmds.exe')
    expect(dshCmdsBinaryRelativePath('darwin', 'arm64')).toBe('bin/darwin-arm64/dsh-cmds')
    expect(dshCmdsBinaryRelativePath('linux', 'x64')).toBe('bin/linux-x64/dsh-cmds')
  })

  it('honors DSH_CMDS_BIN override and empty-string disable', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cmds-test-'))
    const fakeBin = path.join(tmp, 'dsh-cmds')
    fs.writeFileSync(fakeBin, '')
    try {
      expect(resolveDshCmdsBinary({ env: { DSH_CMDS_BIN: fakeBin } })).toBe(fakeBin)
      expect(resolveDshCmdsBinary({ env: { DSH_CMDS_BIN: '' } })).toBeUndefined()
      expect(resolveDshCmdsBinary({ env: { DSH_CMDS_BIN: path.join(tmp, 'missing') } })).toBeUndefined()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('renders non-shadowing fallback functions and handles Windows system32/tree.com', () => {
    const winSnippet = renderDshCmdsFallbackSnippet('C:\\tools\\dsh-cmds.exe', { platform: 'win32' })
    expect(winSnippet).toContain('C:/tools/dsh-cmds.exe')
    expect(winSnippet).toContain('/system32/tree.com')
    expect(winSnippet).toContain('/system32/tree"')
    expect(winSnippet).toContain('command -v bc >/dev/null 2>&1 || bc() { C:/tools/dsh-cmds.exe bc "$@"; }')

    const posixSnippet = renderDshCmdsFallbackSnippet('/usr/local/bin/dsh-cmds', { platform: 'linux' })
    expect(posixSnippet).not.toContain('system32/tree.com')
    expect(posixSnippet).toContain('command -v tree >/dev/null 2>&1 || tree() { /usr/local/bin/dsh-cmds tree "$@"; }')
  })

  it('assembles a single cross-platform npm package and rejects incomplete target sets by default', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cmds-pack-spec-'))
    const binsDir = path.join(tmp, 'bins')
    const outDir = path.join(tmp, 'out')
    const targets = [
      ['darwin', 'arm64', 'dsh-cmds'],
      ['darwin', 'x64', 'dsh-cmds'],
      ['linux', 'arm64', 'dsh-cmds'],
      ['linux', 'x64', 'dsh-cmds'],
      ['win32', 'arm64', 'dsh-cmds.exe'],
      ['win32', 'x64', 'dsh-cmds.exe'],
    ] as const
    try {
      // Incomplete set must fail without --allow-partial.
      fs.mkdirSync(path.join(binsDir, 'win32-x64'), { recursive: true })
      fs.writeFileSync(path.join(binsDir, 'win32-x64', 'dsh-cmds.exe'), 'fake-exe')
      expect(() =>
        execFileSync(process.execPath, [
          'scripts/build-dsh-cmds-packages.mjs',
          '--binaries-dir', binsDir,
          '--out-dir', outDir,
          '--version', '0.1.0',
        ], { stdio: 'pipe' }),
      ).toThrow()

      // Populate all 6 targets and verify the emitted single package layout.
      for (const [platform, arch, exe] of targets) {
        const dir = path.join(binsDir, `${platform}-${arch}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, exe), `fake-${platform}-${arch}`)
      }
      execFileSync(process.execPath, [
        'scripts/build-dsh-cmds-packages.mjs',
        '--binaries-dir', binsDir,
        '--out-dir', outDir,
        '--version', '0.1.0',
      ], { stdio: 'pipe' })

      const pkgDir = path.join(outDir, 'dsh-tool-plus-cmds')
      const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
      expect(manifest.name).toBe('@xiaoso/dsh-tool-plus-cmds')
      expect(manifest.version).toBe('0.1.0')
      expect(manifest.os).toBeUndefined()
      expect(manifest.cpu).toBeUndefined()

      const mod = await import(pathToFileURL(path.join(pkgDir, 'index.mjs')).href)
      for (const [platform, arch, exe] of targets) {
        expect(mod.resolveBinary(platform, arch)).toBe(path.join(pkgDir, 'bin', `${platform}-${arch}`, exe))
      }
      expect(mod.resolveBinary('freebsd', 'x64')).toBeUndefined()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('dsh-cmds inside omp-shell', () => {
  const sessionKey = `dsh-cmds-spec-${process.pid}`
  const binary = resolveDshCmdsBinary()

  afterEach(() => {
    closeSessionShells(sessionKey)
  })

  it.skipIf(binary === undefined)('runs extracted utilities end-to-end inside omp-shell', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cmds-e2e-'))
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'hello world\n')
    try {
      const script = [
        'tree --version | head -n 1',
        'echo "6 * 7" | bc',
        'printf "abc\\n" | rev',
        'printf "AB" | hd | head -n 1',
        'uuidgen | tr -d "\\n" | wc -c',
        `FOO=bar envsubst <<< 'v=$FOO'`,
        'printf "gz-ok\\n" | gzip -c | zcat',
        'printf "zst-ok\\n" | zstd -q | zstdcat',
        'printf "xz-ok\\n" | xz -q | xzcat',
        'zip -q out.zip hello.txt && test -f out.zip && echo zip-ok',
        'free -h | grep -m1 Mem:',
      ].join(' && ')

      const result = await executeBash(script, {
        cwd: dir,
        sessionKey,
        snapshotEnabled: false,
        minimizerEnabled: false,
      })

      expect(result.exitCode, result.output).toBe(0)
      expect(result.output).toMatch(/tree 1\./)
      expect(result.output).toContain('42')
      expect(result.output).toContain('cba')
      expect(result.output).toContain('41 42')
      expect(result.output).toContain('36')
      expect(result.output).toContain('v=bar')
      expect(result.output).toContain('gz-ok')
      expect(result.output).toContain('zst-ok')
      expect(result.output).toContain('xz-ok')
      expect(result.output).toContain('zip-ok')
      expect(result.output).toContain('Mem:')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
