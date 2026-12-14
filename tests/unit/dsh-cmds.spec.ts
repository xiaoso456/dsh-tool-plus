import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { closeSessionShells, executeBash } from '../../src/tools/bash/bash-executor.ts'
import {
  DSH_CMDS_COMMANDS,
  dshCmdsPackageName,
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

  it('computes platform optionalDependencies package names', () => {
    expect(dshCmdsPackageName('win32', 'x64')).toBe('@xiaoso/dsh-cmds-win32-x64')
    expect(dshCmdsPackageName('darwin', 'arm64')).toBe('@xiaoso/dsh-cmds-darwin-arm64')
    expect(dshCmdsPackageName('linux', 'x64')).toBe('@xiaoso/dsh-cmds-linux-x64')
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
