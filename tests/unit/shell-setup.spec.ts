/** What a new shell starts with: the host bash, the user's rc, the init script, safe `rm`, a quiet environment. */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { closeSessionShells, executeBash, getShellConfig } from '../../src/tools/bash/bash-executor.ts'
import { computePathPrefix, DEFAULT_INIT_SCRIPT, defaultInitScriptPath, initLogPath, readInitScript } from '../../src/tools/bash/init-script.ts'
import { buildNonInteractiveEnv } from '../../src/tools/bash/non-interactive-env.ts'
import { rmSafeStatus } from '../../src/tools/bash/rm-safe-status.ts'
import { rmSafeFunction } from '../../src/tools/bash/rm-safe.ts'
import { quoteShellArg } from '../../src/tools/bash/shell-quote.ts'
import { cleanupSnapshots, getOrCreateSnapshot } from '../../src/tools/bash/shell-snapshot.ts'
import { resolveGitBashDirs, resolveWindowsShell } from '../../src/tools/bash/windows-shell.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const windows = process.platform === 'win32'

let nextKey = 0
const runWith = (command: string, options: object) =>
  executeBash(command, { sessionKey: `setup-spec-${++nextKey}`, timeout: 20_000, ...options })

afterEach(() => { vi.unstubAllEnvs() })
afterAll(() => {
  closeSessionShells('setup-spec-')
  cleanupSnapshots()
})

describe('the host bash on Windows', () => {
  const git = { 'bin/bash.exe': '', 'usr/bin/bash.exe': '' }

  it('comes from a known Git install before anything on PATH', () => {
    const [install, onPath] = [tempDir(git), tempDir({ 'bash.exe': '' })]
    const nested = tempDir({ 'Git/bin/bash.exe': '', 'Programs/Git/bin/bash.exe': '' })
    const shell = (env: NodeJS.ProcessEnv): string => resolveWindowsShell({ PATH: onPath, ...env })
    expect(shell({ GIT_INSTALL_ROOT: install })).toBe(path.join(install, 'bin/bash.exe'))
    expect(shell({ ProgramFiles: nested })).toBe(path.join(nested, 'Git/bin/bash.exe'))
    expect(shell({ LOCALAPPDATA: nested })).toBe(path.join(nested, 'Programs/Git/bin/bash.exe'))
    expect(shell({})).toBe(path.join(onPath, 'bash.exe'))
  })

  it('falls back to sh.exe, then cmd.exe, and never to the WSL relay', () => {
    const sh = tempDir({ 'sh.exe': '' })
    const relay = tempDir({ 'Windows/System32/bash.exe': '' })
    expect(resolveWindowsShell({ PATH: sh })).toBe(path.join(sh, 'sh.exe'))
    expect(resolveWindowsShell({ PATH: path.join(relay, 'Windows', 'System32'), ComSpec: 'X:\\cmd.exe' })).toBe('X:\\cmd.exe')
    expect(resolveWindowsShell({ PATH: '' })).toBe('C:\\Windows\\System32\\cmd.exe')
  })

  it('a portable install is found from where its git.exe is', () => {
    const root = tempDir(git)
    for (const binary of ['cmd/git.exe', 'bin/git.exe', 'usr/bin/git.exe', 'mingw64/bin/git.exe']) {
      expect(resolveGitBashDirs({}, () => path.join(root, binary)), binary)
        .toEqual({ root, bin: path.join(root, 'bin'), usrBin: path.join(root, 'usr', 'bin') })
    }
  })

  it('its directories become the PATH prefix; `where git` is asked once', () => {
    const root = tempDir(git)
    const env = {}
    const whereGit = vi.fn(() => path.join(root, 'cmd', 'git.exe'))
    const posix = root.replace(/\\/g, '/')
    expect(computePathPrefix(env, 'win32', whereGit)).toBe(`${posix}/bin;${posix}/usr/bin;`)
    computePathPrefix(env, 'win32', whereGit)
    expect(whereGit).toHaveBeenCalledOnce()
    expect(computePathPrefix({}, 'win32', () => undefined)).toBe('')
    expect(computePathPrefix({ GIT_INSTALL_ROOT: root }, 'linux')).toBe('')
  })
})

describe('the snapshot file', () => {
  const bash = getShellConfig().shell

  it('is one per set of additions, and null when it cannot be written', async () => {
    const make = (additions: string[]) => getOrCreateSnapshot('bash', {}, { captureUserRc: false, additions })
    const first = await make(['A=1'])
    expect(await make(['A=1'])).toBe(first)
    expect(await make(['A=2'])).not.toBe(first)
    expect(fs.readFileSync(first!, 'utf8')).toContain('\nA=1\n')
    const notADirectory = path.join(tempDir({ file: '' }), 'file')
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, notADirectory)
    expect(await make(['A=3'])).toBeNull()
  })

  it.skipIf(!/bash/.test(path.basename(bash)))('carries the rc of the user over, with the host environment and our lines last', async () => {
    const HOME = tempDir({
      '.bashrc': [
        "alias greet='echo hi'",
        "alias broken='(alias; declare -f) | cat'",
        'helper() { command "$SNAPSHOT_SPEC_TOOL" "$@"; }',
      ].join('\n'),
      'bash-env': 'alias leaked=1',
    })
    vi.stubEnv('SNAPSHOT_SPEC_TOOL', '/opt/tool')
    vi.stubEnv('BASH_ENV', path.join(HOME, 'bash-env').replace(/\\/g, '/'))
    const file = await getOrCreateSnapshot(bash, { HOME: HOME.replace(/\\/g, '/') }, {
      captureUserRc: true, additions: ['OURS=last'], platform: 'linux', timeoutMs: 20_000,
    })
    const text = fs.readFileSync(file!, 'utf8')
    expect(text).toContain("alias -- greet='echo hi'")
    expect(text).toContain('helper ()')
    expect(text).toMatch(/SNAPSHOT_SPEC_TOOL=.*\/opt\/tool/)
    expect(text).toMatch(/^export PATH=/m)
    // The embedded shell cannot expand such an alias; it would break the command it names.
    expect(text).not.toContain('broken')
    expect(text).not.toContain('leaked')
    expect(text.trimEnd().endsWith('OURS=last')).toBe(true)
  }, 30_000)

  it('still has our lines when the rc cannot be captured', async () => {
    const file = await getOrCreateSnapshot('no-such-bash', {}, { captureUserRc: true, additions: ['OURS=1'], platform: 'linux' })
    expect(fs.readFileSync(file!, 'utf8')).toContain('OURS=1')
  })
})

describe('the init script', () => {
  it('is the copy under $DSH_HOME, or the built-in one', () => {
    const DSH_HOME = tempDir({ 'tool-plus/bash-init.sh': 'export MINE=1\n' })
    expect(readInitScript({ DSH_HOME })).toMatchObject({ source: 'user', content: 'export MINE=1\n', path: defaultInitScriptPath({ DSH_HOME }) })
    expect(readInitScript({ DSH_HOME: tempDir() })).toMatchObject({ source: 'default', content: DEFAULT_INIT_SCRIPT, exists: false })
  })

  it('runs before the command when on, not at all when off, and cannot break the shell', async () => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': 'export INIT_SPEC=ran\nno-such-command-in-init' }))
    const on = await runWith('echo "[$INIT_SPEC]"', { initScriptEnabled: true })
    const off = await runWith('echo "[$INIT_SPEC]"', { initScriptEnabled: false })
    expect(on).toMatchObject({ exitCode: 0, output: '[ran]\n' })
    expect(off.output).toBe('[]\n')
  })

  it('shows the errors of the last run only, so a fixed script stops looking broken', async () => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': 'no-such-command-in-init' }))
    await runWith('true', { initScriptEnabled: true })
    expect(fs.readFileSync(initLogPath(), 'utf8')).toContain('no-such-command-in-init')
    fs.writeFileSync(defaultInitScriptPath(), 'export FIXED=1')
    await runWith('true', { initScriptEnabled: true })
    expect(fs.readFileSync(initLogPath(), 'utf8')).toBe('')
    fs.rmSync(initLogPath())
  })

  it('the built-in one succeeds with nothing to do', async () => {
    const script = path.join(tempDir({ 'init.sh': DEFAULT_INIT_SCRIPT }), 'init.sh')
    const result = await runWith(`source ${quoteShellArg(script.replace(/\\/g, '/'))} && echo ok`, { env: { TOOL_PLUS_PATH_PREFIX: '' } })
    expect(result).toMatchObject({ exitCode: 0, output: 'ok\n' })
  })

  it.skipIf(!windows || computePathPrefix() === '')('the built-in one puts the real Git directories first on Windows', async () => {
    vi.stubEnv('DSH_HOME', tempDir())
    const result = await runWith('printf "%s" "$PATH"', { initScriptEnabled: true })
    expect(result.output.startsWith(computePathPrefix().split(';')[0]!)).toBe(true)
  })
})

describe.skipIf(!windows)('switches of Windows programs written with two slashes', () => {
  it.each([
    ['cmd //c echo hi', 'hi'],
    ['cmd //C "echo a & echo b"', 'a \nb'],
    ['echo data | cmd //c findstr dat', 'data'],
    ['cmd //c "exit 5"; echo $?', '5'],
    ['cmd //c echo //server/share', '//server/share'],
    ['cmd /c echo //kept', '//kept'],
    ['tasklist //FI "PID eq $$" //NH >/dev/null; echo $?', '0'],
  ])('%s', async (command, output) => {
    expect((await runWith(command, {})).output.trim()).toBe(output)
  })

  it("the user's own function wins", async () => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': 'cmd() { echo mine; }' }))
    expect((await runWith('cmd //c echo hi', { initScriptEnabled: true })).output).toBe('mine\n')
  })
})

describe('safe rm', () => {
  it('follows the setting in both directions', async () => {
    const kind = async (rmSafe: boolean) => (await runWith('type -t rm', { rmSafe })).output.trim()
    expect(await kind(true)).toBe('function')
    expect(await kind(false)).not.toBe('function')
    expect(await kind(true)).toBe('function')
  })

  it('hands its arguments over untouched', async () => {
    const dir = tempDir({ "it's a cli.mjs": 'console.log(JSON.stringify(process.argv.slice(2)))' })
    const definition = rmSafeFunction(process.execPath, path.join(dir, "it's a cli.mjs"))
    const result = await runWith(`${definition}; rm -rf 'a b' "" '$x'`, {})
    expect(JSON.parse(result.output.trimEnd().split('\n').at(-1)!)).toEqual(['-rf', 'a b', '', '$x'])
  })

  it('the settings page asks a real shell', async () => {
    const cli = path.join(tempDir({ 'cli.mjs': '' }), 'cli.mjs')
    expect(await rmSafeStatus(resolveConfig({ rmSafe: false }), cli)).toEqual({ status: 'disabled' })
    expect(await rmSafeStatus(resolveConfig({}), path.join(os.tmpdir(), 'no-such-cli.mjs'))).toEqual({ status: 'failed', reason: 'cli-missing' })
    expect(await rmSafeStatus(resolveConfig({}), cli)).toEqual({ status: 'injected', verified: true })
  })
})

describe('the non-interactive environment', () => {
  it('turns off pagers, prompts and colour, and lets the caller win', () => {
    expect(buildNonInteractiveEnv({ PAGER: 'less' }, {}, 'linux'))
      .toMatchObject({ PAGER: 'less', GIT_PAGER: 'cat', TERM: 'dumb', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0', EDITOR: 'true', CI: 'true' })
  })

  it('leaves out CI on request, on both platforms', () => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(buildNonInteractiveEnv(undefined, { PI_BASH_NO_CI: '1' }, platform)).not.toHaveProperty('CI')
    }
  })

  it('asks for UTF-8 on Windows unless the user chose something', () => {
    expect(buildNonInteractiveEnv(undefined, {}, 'win32')).toMatchObject({ PYTHONUTF8: '1', LANG: 'C.UTF-8' })
    expect(buildNonInteractiveEnv(undefined, { pythonutf8: '0', LC_CTYPE: 'x' }, 'win32')).not.toHaveProperty('PYTHONUTF8')
    expect(buildNonInteractiveEnv(undefined, { LC_CTYPE: 'x' }, 'win32')).not.toHaveProperty('LANG')
    expect(buildNonInteractiveEnv(undefined, {}, 'linux')).not.toHaveProperty('PYTHONUTF8')
  })
})
