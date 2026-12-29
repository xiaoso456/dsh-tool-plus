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

  it.each(['mingw64', 'ucrt64', 'clangarm64', 'mingw32'])("finds git's own program under %s", (dir) => {
    const root = tempDir({ ...git, 'bin/git.exe': '', [`${dir}/bin/git.exe`]: '' })
    expect(resolveGitBashDirs({ GIT_INSTALL_ROOT: root })?.git).toBe(path.join(root, dir, 'bin', 'git.exe'))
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

  it('calls that come while it is being made get the same file', async () => {
    // Another file would mean another session shell, where the variables of the others are missing.
    const make = () => getOrCreateSnapshot(bash, { HOME: tempDir().replace(/\\/g, '/') }, { captureUserRc: true, additions: ['SHARED=1'], platform: 'linux', timeoutMs: 20_000 })
    expect(new Set(await Promise.all([make(), make(), make()])).size).toBe(1)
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

  it.skipIf(!windows || computePathPrefix() === '')('the built-in one puts the real Git directories first on Windows', async () => {
    vi.stubEnv('DSH_HOME', tempDir())
    const result = await runWith('printf "%s" "$PATH"', { initScriptEnabled: true })
    expect(result.output.startsWith(computePathPrefix().split(';')[0]!)).toBe(true)
  })
})

describe('the built-in init script', () => {
  /** A folder that `/tmp/<name>` reaches, with a space in the way. */
  const inTemp = tempDir({ 'a b/deep/f': '' })
  const name = path.basename(inTemp)
  /** What `pwd` says there, without the 8.3 names Windows may have in `TMP`. */
  const real = (dir: string): string => fs.realpathSync.native(dir.trim()).toLowerCase()
  const elsewhere = tempDir()
  const run = (command: string, userScript?: string) => {
    vi.stubEnv('DSH_HOME', tempDir(userScript === undefined ? {} : { 'tool-plus/bash-init.sh': userScript }))
    return runWith(command, { initScriptEnabled: true, snapshotEnabled: false, cwd: elsewhere })
  }

  it.skipIf(!windows).each([
    [`cd /tmp/${name}; pwd`, inTemp],
    [`true && cd "/tmp/${name}/a b" && pwd`, path.join(inTemp, 'a b')],
    [`(cd /tmp/${name}/a\\ b/deep && pwd)`, path.join(inTemp, 'a b/deep')],
    [`cd -- /tmp/${name}; pwd`, inTemp],
    [`cd /tmp/${name}; cd "a b"; cd ..; pwd`, inTemp],
    [`set -eu; cd /tmp/${name}; pwd`, inTemp],
    [`pushd /tmp/${name} >/dev/null; pwd`, inTemp],
    [`cd /tmp/${name}; cd - >/dev/null; pwd`, elsewhere],
    [`pushd /tmp/${name} >/dev/null; popd >/dev/null; pwd`, elsewhere],
    ['set -u; cd; pwd', os.homedir()],
  ])('changes directory: %s', async (command, expected) => {
    const result = await run(command)
    expect(result.exitCode, result.output).toBe(0)
    expect(real(result.output)).toBe(real(expected))
  })

  it.each([`/tmp/${name}-missing`, `/tmp/${name}/a b/deep/f`, `/tmpfoo-${name}`])('cd %s fails and stays', async (target) => {
    const result = await run(`cd "${target}" 2>/dev/null; echo $?; pwd`)
    const [exitCode, cwd] = result.output.trim().split(/\r?\n/)
    expect(exitCode).toBe('1')
    expect(real(cwd!)).toBe(real(elsewhere))
  })

  it.skipIf(!windows).each([
    ['cmd //c echo hi', 'hi'],
    ['cmd //C "echo a & echo b"', 'a \nb'],
    ['echo data | cmd //c findstr dat', 'data'],
    ['cmd //c "exit 5"; echo $?', '5'],
    ['cmd //c echo //server/share', '//server/share'],
    ['cmd /c echo //kept', '//kept'],
    ['set -eu; cmd //c echo hi', 'hi'],
    ['tasklist //FI "PID eq $$" //NH >/dev/null; echo $?', '0'],
  ])('passes the switches of a Windows program on: %s', async (command, output) => {
    expect((await run(command)).output.trim()).toBe(output)
  })

  it.skipIf(!windows).each([
    ['curl -s -o /dev/null -w "%{filename_effective}" "$url" && echo " ok"', 'NUL ok'],
    ['curl -so/dev/null -w "%{filename_effective}" "$url" && echo " ok"', 'NUL ok'],
    ['set -eu; curl -s --output /dev/null "$url"; echo $?', '0'],
    ['curl -s -o /dev/null "$url-missing" 2>/dev/null; echo $?', '37'],
    ['curl -s "$url" | cat', '/dev/null'],
  ])('lets curl throw its output away: %s', async (command, output) => {
    const file = path.join(tempDir({ page: '/dev/null' }), 'page').replace(/\\/g, '/')
    expect((await run(`url="file:///${file}"; ${command}`)).output.trim()).toBe(output)
  })

  describe.skipIf(!windows)('git', () => {
    // A Git Bash that started the tests leaves MSYSTEM behind, which keeps the launcher.
    const git = async (command: string) => (await run(`unset MSYSTEM; ${command}`)).output.trim()

    it('starts one process, not two', async () => {
      const parents = "GIT_TRACE2_EVENT=1 git version 2>&1 >/dev/null | grep -o '\"ancestry\":.*'"
      expect(await git(parents)).toMatch(/^"ancestry":\["(?!git\.exe)/)
      expect(await git(`unset -f git; ${parents}`)).toMatch(/^"ancestry":\["git\.exe"/)
    })

    it.each([
      ['git config --get spec.no; echo $?', '1'],
      ['git -c spec.a="x  y" config spec.a', 'x  y'],
      ['printf hi | git hash-object --stdin | cut -c1-8', '32f95c0d'],
      [`git -c alias.e='!test -n "$MSYSTEM" && command -v ssh >/dev/null && echo ssh' e`, 'ssh'],
      ['set -eu; GIT_AUTHOR_NAME=me GIT_AUTHOR_EMAIL=a@b git var GIT_AUTHOR_IDENT | cut -d" " -f1,2', 'me <a@b>'],
    ])('works as the launcher does: %s', async (command, output) => {
      expect(await git(command)).toBe(output)
      expect(await git(`unset -f git; ${command}`)).toBe(output)
    })

    it.each([
      ['is gone after an update', 'TOOL_PLUS_GIT=C:/none/git.exe'],
      ['was never found', 'unset TOOL_PLUS_GIT'],
      ['would not complete PATH', 'export MSYSTEM=MINGW64'],
    ])('still runs where its own program %s', async (_label, setup) => {
      expect(await git(`set -eu; ${setup}; git --version`)).toMatch(/^git version /)
    })
  })

  it("the user's own function wins, defined before or after it", async () => {
    const mine = 'cmd() { echo mine; }; cd() { echo "mine $1"; }; git() { echo my git; }'
    for (const script of [`${mine}\n${DEFAULT_INIT_SCRIPT}`, `${DEFAULT_INIT_SCRIPT}\n${mine}`]) {
      expect((await run('cmd //c echo hi; cd /tmp/x; git', script)).output).toBe('mine\nmine /tmp/x\nmy git\n')
    }
  })

  it('makes aliases usable: those a command sets, and those written into the script', async () => {
    const mine = await run('greet', `${DEFAULT_INIT_SCRIPT}\nalias greet='echo hello'`)
    expect(mine.output).toBe('hello\n')
    const sessionKey = 'spec-alias'
    await runWith("alias later='echo set earlier'", { initScriptEnabled: true, sessionKey })
    expect((await runWith('later', { initScriptEnabled: true, sessionKey })).output).toBe('set earlier\n')
  })

  it("the safe rm says only what it has to say, also where Node warns about its proxy support", async () => {
    const cli = path.join(tempDir({ 'cli.mjs': 'console.log(process.argv.slice(2).join("|"))' }), 'cli.mjs')
    const result = await runWith(`${rmSafeFunction(process.execPath, cli)}; rm -r 'a b' c`, { env: { NODE_USE_ENV_PROXY: '1' } })
    expect(result.output).toBe('-r|a b|c\n')
  })

  it.each([
    ['the safe rm', 'rm', {}],
    ['a choice of the Command Panel', 'zzcmd', { zzcmd: { mode: 'custom', path: '/opt/zz' } }],
  ])("an alias of the user's does not keep %s from being defined", async (_label, name, commands) => {
    vi.stubEnv('DSH_HOME', tempDir({
      'tool-plus/bash-init.sh': `${DEFAULT_INIT_SCRIPT}\nalias ${name}='${name} -i'`,
      'tool-plus/commands.json': JSON.stringify({ commands }),
    }))
    const result = await runWith(`declare -F ${name}; echo end`, { initScriptEnabled: true, rmSafe: true })
    expect(result.output).toBe(`${name}\nend\n`)
  })

  it('leaves the shell alone where the host passes nothing, as off Windows', async () => {
    const script = path.join(tempDir({ 'init.sh': DEFAULT_INIT_SCRIPT }), 'init.sh')
    const result = await runWith(`source ${quoteShellArg(script.replace(/\\/g, '/'))} && declare -F cd pushd cmd taskkill tasklist curl git; echo ok`, { snapshotEnabled: false })
    expect(result).toMatchObject({ exitCode: 0, output: 'ok\n' })
  })
})
