/** The Command Panel: what the shell can run, where each name comes from, and the user's choice between them. */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en, zh } from '../../src/client/locales.ts'
import { bundledCommandsView } from '../../src/client/native-status-text.ts'
import { resolveConfig } from '../../src/config/settings.ts'
import { browseDirectory } from '../../src/host/command-browse.ts'
import { closeSessionShells, executeBash } from '../../src/tools/bash/bash-executor.ts'
import { buildCatalog, debugCommand, inspectShellEnv, scanCommands } from '../../src/tools/bash/command-catalog.ts'
import { buildCommandScript, parseCommandSettings, writeCommandSettings, type CommandOverride } from '../../src/tools/bash/command-config.ts'
import { DSH_CMDS_COMMANDS, resolveDshCmdsBinary } from '../../src/tools/bash/dsh-cmds.ts'
import { bundledCommandsStatus, commandsDirOf, commandsPathSnippet, installCommands } from '../../src/tools/bash/dsh-cmds-install.ts'
import { readPathPrograms, splitPathEntries } from '../../src/tools/bash/path-programs.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const windows = process.platform === 'win32'
const slashed = (value: string): string => value.replace(/\\/g, '/')

afterEach(() => { vi.unstubAllEnvs() })

describe('the file picker', () => {
  const root = tempDir({ 'bin/x': '', 'docs/x': '', 'zip.exe': 'MZ', 'zstd.cmd': '', 'notes.txt': '', '.hidden.exe': '' })
  const names = (value: ReturnType<typeof browseDirectory>): string[] => value.entries.map(({ name }) => name)

  it('lists folders, then what can be run; everything but dotfiles on request', () => {
    const value = browseDirectory({ dir: root })
    expect(names(value)).toEqual(['bin', 'docs', 'zip.exe', 'zstd.cmd'])
    expect(value.entries[2]).toEqual({ name: 'zip.exe', path: `${slashed(root)}/zip.exe`, kind: 'file', size: 2 })
    expect(names(browseDirectory({ dir: root, showAll: true }))).toEqual(['bin', 'docs', 'notes.txt', 'zip.exe', 'zstd.cmd'])
  })

  it('starts at home, goes up as far as the volume root, and says when it stops short', () => {
    expect(browseDirectory(undefined).dir).toBe(slashed(os.homedir()))
    expect(browseDirectory({ dir: path.join(root, 'bin') }).parent).toBe(slashed(root))
    expect(browseDirectory({ dir: path.parse(root).root }).parent).toBeNull()
    expect(browseDirectory({ dir: root }, 2)).toMatchObject({ truncated: true, entries: { length: 2 } })
  })

  it('explains a folder it cannot open', () => {
    expect(() => browseDirectory({ dir: path.join(root, 'missing') })).toThrow(/目录不存在/)
    expect(() => browseDirectory({ dir: path.join(root, 'zip.exe') })).toThrow(/不是目录/)
  })
})

describe('the saved choices', () => {
  it('a broken file or entry is ignored, the rest is kept', () => {
    for (const text of ['{', 'null', '{"commands":[]}']) expect(parseCommandSettings(text)).toEqual({ commands: {} })
    expect(parseCommandSettings(JSON.stringify({ commands: {
      zip: { mode: 'system' }, '7z': { mode: 'custom', path: 'D:/7z.exe', args: ['-mx=9', 3] },
      bad: { mode: 'sometimes' }, nopath: { mode: 'custom' },
    } }))).toEqual({ commands: { zip: { mode: 'system' }, '7z': { mode: 'custom', path: 'D:/7z.exe', args: ['-mx=9'] } } })
  })

  it('never puts a name into the script that is not a command name', () => {
    expect(buildCommandScript({ commands: { 'a; rm -rf /': { mode: 'system' }, 'a b': { mode: 'custom', path: '/x' } } })).toEqual([])
  })
})

describe('the catalog', () => {
  const raw = { builtins: ['cd', 'cat'], disabled: [], commands: ['cd', 'cat', 'git', 'zip', 'gzip', 'rev'], functions: ['conda', 'rev'] }
  const system = (name: string) => name === 'tree' ? 'C:/Windows/System32/tree.com' : ['cd', 'git', 'gzip'].includes(name) ? `C:/bin/${name}.exe` : undefined
  const listed = ['zip', 'cat', 'cd', 'conda', 'git', 'ghost', 'tree', 'gzip', 'rev']
  const rows = (overrides: Parameters<typeof buildCatalog>[1]) => Object.fromEntries(
    buildCatalog(raw, overrides, system).entries.filter(({ name }) => listed.includes(name)).map(({ name, ...row }) => [name, row]))

  it('names each command once, by where it comes from', () => {
    expect(rows({})).toEqual({
      zip: { origin: 'new', active: 'builtin' },
      cat: { origin: 'omp', active: 'builtin' },
      cd: { origin: 'bash', active: 'builtin', systemPath: 'C:/bin/cd.exe' },
      conda: { origin: 'fn', active: 'function' },
      git: { origin: 'sys', active: 'path' },
      // Also among ours, but the system and the user come first.
      gzip: { origin: 'sys', active: 'path' },
      rev: { origin: 'fn', active: 'function' },
    })
  })

  // The panel lists by origin: a row that changed it would vanish from the list it was picked in.
  it('a choice changes what answers, not where the command comes from', () => {
    const own = (name: string) => ({ mode: 'custom', path: `D:/${name}.exe` } as const)
    expect(rows({ zip: own('zip'), cat: own('cat'), cd: { mode: 'system' }, git: own('git'), ghost: own('ghost'), tree: { mode: 'system' } })).toMatchObject({
      zip: { origin: 'new', active: 'custom', customPath: 'D:/zip.exe' },
      cat: { origin: 'omp', active: 'custom' },
      cd: { origin: 'bash', active: 'system', systemPath: 'C:/bin/cd.exe' },
      git: { origin: 'sys', active: 'custom', systemPath: 'C:/bin/git.exe' },
      tree: { origin: 'new', active: 'system' },
      // Not known to the shell without the choice, and listed all the same.
      ghost: { origin: 'custom', active: 'custom' },
    })
  })

  it('reads PATH in both of its Windows spellings', () => {
    const native = ['C:\\Windows\\System32', 'D:\\Tools']
    expect(splitPathEntries('C:\\Windows\\System32;D:\\Tools', 'win32')).toEqual(native)
    expect(splitPathEntries('/c/Windows/System32:/d/Tools', 'win32')).toEqual(native)
    expect(splitPathEntries('/usr/local/bin:/usr/bin', 'linux')).toEqual(['/usr/local/bin', '/usr/bin'])
  })

  it('takes a program from the first directory of PATH that has it', async () => {
    const program = (name: string): string => windows ? `${name}.exe` : name
    const [first, second] = [tempDir({ [program('both')]: '', 'folder/x': '' }), tempDir({ [program('both')]: '', [program('late')]: '' })]
    const files = [path.join(first, program('both')), path.join(second, program('both')), path.join(second, program('late'))]
    for (const file of files) fs.chmodSync(file, 0o755)
    fs.writeFileSync(path.join(second, 'notes.txt'), '')
    const { names, find } = await readPathPrograms([first, path.join(first, 'gone'), second])
    expect([...names].sort()).toEqual(['both', 'late'])
    expect(['both', 'late', 'folder', 'absent'].map(find)).toEqual([files[0], files[2], undefined, undefined])
  })

  it.runIf(windows)('tries the Windows extensions in their order, in any case', async () => {
    const dir = tempDir({ 'Tool.CMD': '', 'tool.exe': '', 'script': '' })
    const { names, find } = await readPathPrograms([dir])
    expect(find('TOOL')).toBe(path.join(dir, 'tool.exe'))
    // A shell runs such a file, but it is not a command name Windows would offer.
    expect(find('script')).toBe(path.join(dir, 'script'))
    expect(names).not.toContain('script')
  })
})

describe('in a real shell', () => {
  const config = resolveConfig({})
  const program = tempDir({ 'show args.mjs': 'console.log(JSON.stringify(process.argv.slice(2)))' })

  beforeEach(() => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': `export PATH="${slashed(program)}${path.delimiter}$PATH"\nfrom_init() { echo init-ran; }\n` }))
  })
  afterAll(() => { closeSessionShells('commands-spec') })

  it('finds builtins, bundled commands and the programs on PATH, and what the init script added', async () => {
    const { entries } = await scanCommands(config)
    const count = (origin: string): number => entries.filter(entry => entry.origin === origin).length
    expect(count('bash')).toBeGreaterThanOrEqual(50)
    expect(count('omp')).toBeGreaterThanOrEqual(80)
    expect(count('sys')).toBeGreaterThan(50)
    expect(entries.find(({ name }) => name === 'from_init')).toMatchObject({ origin: 'fn' })
    // A settings change is a different shell: the cached list must not answer for it.
    const without = await scanCommands(resolveConfig({ bashInitEnabled: false }))
    expect(without.entries.find(({ name }) => name === 'from_init')).toBeUndefined()
  }, 30_000)

  it('does not take what the built-in init script defines for a function of the user', async () => {
    vi.stubEnv('DSH_HOME', tempDir())
    const { entries } = await scanCommands(resolveConfig({ snapshotEnabled: false }))
    expect(entries.filter(({ origin }) => origin === 'fn')).toEqual([])
    expect(entries.find(({ name }) => name === 'cd')).toMatchObject({ active: 'builtin' })
    if (process.platform === 'win32') expect(entries.find(({ name }) => name === 'cmd')).toMatchObject({ origin: 'sys', active: 'path' })
  }, 30_000)

  it('tries a command out, and reports the environment', async () => {
    expect((await debugCommand(config, { script: 'from_init' })).primary).toMatchObject({ exitCode: 0, output: 'init-ran\n' })
    const tried = await debugCommand(config, { script: "printf 'a 10\\nb 25\\n' | awk '{s+=$2} END{print s}'" })
    expect(tried).toEqual({ primary: expect.objectContaining({ exitCode: 0, output: '35\n' }) })
    // The same line, with `awk` answered by another program: only that one changes.
    const compared = await debugCommand(config, { script: "echo 'ok' | awk --no-warnings --eval 'process.stdin.pipe(process.stdout)'", compareWith: { name: 'awk', path: process.execPath } })
    expect(compared.primary.output).not.toBe('ok\n')
    expect(compared.systemCompare).toMatchObject({ exitCode: 0, output: 'ok\n' })
    const bracket = await debugCommand(config, { script: '[ --version', compareWith: { name: '[', path: process.execPath } })
    expect(bracket.systemCompare).toMatchObject({ exitCode: 0, output: expect.stringContaining(process.version) })
    const env = await inspectShellEnv(config)
    expect(env.pathEntries.map(slashed)).toContain(slashed(program))
    expect(env).toMatchObject({ initScriptEnabled: true, initScriptExists: true })
    expect(await inspectShellEnv(resolveConfig({ bashInitEnabled: false }))).toMatchObject({ initScriptEnabled: false })
  }, 30_000)

  it('a choice takes effect in the next shell', async () => {
    writeCommandSettings({ commands: {
      // One of OMP's own utilities and one of bash's builtins: they step aside differently.
      // `node` is neither, so there is nothing to step aside.
      cat: { mode: 'system' }, printf: { mode: 'system' }, node: { mode: 'system' },
      '2show': { mode: 'custom', path: process.execPath, args: [path.join(program, 'show args.mjs'), '--fixed'] },
    } })
    const { output } = await executeBash('echo through | cat; type -t cat printf node; 2show "a b"', { sessionKey: 'commands-spec-choice' })
    const [piped, cat, printf, node, ...shown] = output.trimEnd().split('\n')
    expect({ piped, cat, printf, node }).toEqual({ piped: 'through', cat: 'function', printf: 'file', node: 'file' })
    expect(shown.at(-1)).toBe('["--fixed","a b"]')
  })

  it('a chosen command stays where it was in the list', async () => {
    const names = ['cat', 'printf', 'test', '[', 'zip', 'node']
    const origins = async () => {
      const { entries } = await scanCommands(config, true)
      return names.map(name => entries.find(entry => entry.name === name)?.origin)
    }
    const before = await origins()
    const own: CommandOverride = { mode: 'custom', path: process.execPath }
    writeCommandSettings({ commands: { cat: { mode: 'system' }, printf: { mode: 'system' }, test: own, '[': own, zip: own, node: own } })
    expect(before.slice(0, 4)).toEqual(['omp', 'bash', 'bash', 'bash'])
    expect(await origins()).toEqual(before)
  }, 30_000)

  it('choosing the system program changes nothing when there is none', async () => {
    const script = buildCommandScript({ commands: { cat: { mode: 'system' } } }).join('\n')
    const { output } = await executeBash(`PATH=/nowhere\n${script}\necho kept | cat`, { sessionKey: 'commands-spec-absent' })
    expect(output.trim()).toBe('kept')
  })
})

describe('the bundled commands', () => {
  it('can be pointed elsewhere or switched off', () => {
    const file = path.join(tempDir({ 'dsh-cmds': '' }), 'dsh-cmds')
    const at = (DSH_CMDS_BIN: string) => resolveDshCmdsBinary({ env: { DSH_CMDS_BIN } })
    expect(at(file)).toBe(file)
    expect(at('')).toBeUndefined()
    expect(at(`${file}-missing`)).toBeUndefined()
  })

  const fileOf = (program: string, name: string) => path.join(commandsDirOf(program), windows ? `${name}.exe` : name)
  /** A place of its own for the real program, or for `content`. */
  const placed = (content: string | Uint8Array = fs.readFileSync(resolveDshCmdsBinary()!)): string => {
    const program = path.join(tempDir({ 'bin/dsh-cmds.exe': content }), 'bin/dsh-cmds.exe')
    fs.chmodSync(program, 0o755)
    return program
  }

  describe('the settings page', () => {
    const check = async (facts: Parameters<typeof bundledCommandsStatus>[0]) => {
      const status = await bundledCommandsStatus(facts)
      for (const locale of [zh, en]) {
        expect(bundledCommandsView(key => locale[key], status).problem !== undefined).toBe(status.status === 'failed')
      }
      return status
    }

    it('says what is missing', async () => {
      const [shipped, version] = ['/pkg/dsh-cmds', '0.1.1']
      expect(await check({ program: undefined, shipped: undefined, version: undefined })).toEqual({ status: 'failed', reason: 'package-missing' })
      expect(await check({ program: undefined, shipped: undefined, version })).toEqual({ status: 'failed', reason: 'binary-missing' })
      expect(await check({ program: undefined, shipped, version })).toEqual({ status: 'failed', reason: 'not-loaded' })
      // Found when the first shell needed it, and removed since.
      expect(await check({ program: '/gone/dsh-cmds', shipped: undefined, version })).toEqual({ status: 'failed', reason: 'binary-missing' })
    })

    it('says when the commands cannot be put in place, or do not run', async () => {
      const blocked = placed('')
      fs.writeFileSync(commandsDirOf(blocked), 'a file where the directory should be')
      const notInstalled = await check({ program: blocked, shipped: blocked, version: '1' })
      expect(notInstalled).toEqual({ status: 'failed', reason: 'not-installed', dir: commandsDirOf(blocked) })
      for (const locale of [zh, en]) expect(bundledCommandsView(key => locale[key], notInstalled).problem).toContain(commandsDirOf(blocked))
      const broken = placed('not a program')
      expect(await check({ program: broken, shipped: broken, version: '1' })).toEqual({ status: 'failed', reason: 'not-runnable' })
    })

    it.skipIf(resolveDshCmdsBinary() === undefined)('names the version once they run, and puts back what is gone', async () => {
      const program = placed()
      expect(await check({ program, shipped: program, version: '1.2.3' })).toEqual({ status: 'active', version: '1.2.3' })
      expect(await check({ program, shipped: '/another/dsh-cmds', version: '1.2.3' })).toEqual({ status: 'active', version: 'local' })
      for (const name of ['rev', 'zip']) fs.rmSync(fileOf(program, name))
      expect(await check({ program, shipped: program, version: '1.2.3' })).toEqual({ status: 'active', version: '1.2.3' })
      expect(DSH_CMDS_COMMANDS.filter(name => !fs.existsSync(fileOf(program, name)))).toEqual([])
    })
  })

  describe('as files', () => {
    it('are there under every name, follow the program when it changes, and are left alone otherwise', async () => {
      const program = placed('program 1')
      const contents = () => new Set(DSH_CMDS_COMMANDS.map(name => fs.readFileSync(fileOf(program, name), 'utf8')))
      // Two DSH may start at the same time.
      await Promise.all([1, 2, 3].map(() => installCommands(program)))
      expect(contents()).toEqual(new Set(['program 1']))
      const before = fs.statSync(fileOf(program, 'zip'), { bigint: true }).ctimeNs
      await installCommands(program)
      expect(fs.statSync(fileOf(program, 'zip'), { bigint: true }).ctimeNs).toBe(before)
      fs.rmSync(program)
      fs.writeFileSync(program, 'another program')
      await installCommands(program)
      expect(contents()).toEqual(new Set(['another program']))
      expect(fs.readdirSync(commandsDirOf(program))).toHaveLength(DSH_CMDS_COMMANDS.length)
    })

    it('are copies where the file system has no links, and not copied again', async () => {
      const program = placed('program 1')
      const links = vi.spyOn(fs.promises, 'link').mockRejectedValue(new Error('EPERM'))
      const copies = vi.spyOn(fs.promises, 'copyFile')
      try {
        await installCommands(program)
        expect(fs.readFileSync(fileOf(program, 'rev'), 'utf8')).toBe('program 1')
        expect(copies).toHaveBeenCalledTimes(DSH_CMDS_COMMANDS.length)
        await installCommands(program)
        expect(copies).toHaveBeenCalledTimes(DSH_CMDS_COMMANDS.length)
      } finally {
        links.mockRestore()
        copies.mockRestore()
      }
    })

    it('cost only themselves where they cannot be put in place', async () => {
      const blocked = placed('')
      fs.writeFileSync(commandsDirOf(blocked), 'a file where the directory should be')
      vi.stubEnv('DSH_CMDS_BIN', blocked)
      vi.resetModules()
      const shells = await import('../../src/tools/bash/bash-executor.ts')
      expect(await shells.executeBash('echo fine; echo "$PATH"', { sessionKey: 'commands-spec-blocked' }))
        .toMatchObject({ exitCode: 0, output: expect.stringMatching(/^fine\n(?!.*commands\n)/) })
      shells.closeSessionShells('commands-spec')
    })

    it.skipIf(resolveDshCmdsBinary() === undefined)('are put there when the plugin starts', async () => {
      const rev = fileOf(resolveDshCmdsBinary()!, 'rev')
      vi.resetModules()
      fs.rmSync(rev, { force: true })
      const host = await (await import('../support/plugin-host.ts')).mountPlugin({})
      await vi.waitFor(() => expect(fs.existsSync(rev)).toBe(true), 10_000)
      await host.dispose()
    })
  })

  describe.skipIf(resolveDshCmdsBinary() === undefined)('in a shell', () => {
    // Only what every system has, and nothing of ours: the outcome must not depend on what this machine has installed.
    const bare = windows ? 'C:/Windows/System32' : tempDir()
    // A script names the shell it wants.
    if (!windows) fs.symlinkSync('/bin/bash', path.join(bare, 'bash'))
    const run = async (command: string, init = '', options = {}) => {
      vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': `export PATH='${bare}'\n${init}` }))
      const cwd = tempDir({ 'in.txt': 'abc\n', 's.sh': 'rev in.txt\n', 'x.sh': '#!/usr/bin/env bash\nrev in.txt\n' })
      fs.chmodSync(path.join(cwd, 'x.sh'), 0o755)
      return (await executeBash(command, { cwd, initScriptEnabled: true, sessionKey: `commands-spec-${path.basename(cwd)}`, ...options })).output.trim()
    }

    it.each([
      'rev in.txt', 'cat in.txt | rev', 'echo "$(rev in.txt)"', 'source ./s.sh', 'bash s.sh', 'sh s.sh', './x.sh', "bash -c 'rev in.txt'",
      'echo in.txt | xargs rev', 'env rev in.txt', 'find . -name in.txt -exec rev {} \\;',
    ])('answer to `%s`', async (command) => {
      expect(await run(command)).toBe('cba')
    })

    it('answer in a command that is wrapped in `bash -c`', async () => {
      expect(await run('rev in.txt', '', { useShellCommandWrapper: true })).toBe('cba')
    })

    it('come after what the user has, however and whenever it got there', async () => {
      const mine = tempDir({ [windows ? 'rev.cmd' : 'rev']: windows ? '@echo mine\r\n' : '#!/bin/sh\necho mine\n' })
      if (!windows) fs.chmodSync(path.join(mine, 'rev'), 0o755)
      const add = `export PATH="${slashed(mine)}${path.delimiter}$PATH"`
      expect(await run('rev in.txt', add)).toBe('mine')
      expect(await run(`${add}; rev in.txt`)).toBe('mine')
      expect(await run('rev in.txt', 'rev() { echo function; }')).toBe('function')
      expect(await run('rev in.txt', "alias rev='echo alias'; shopt -s expand_aliases")).toBe('alias in.txt')
    })

    it.runIf(windows)('replace the `tree` of Windows, but not another one or a function', async () => {
      expect(await run('tree --version')).toMatch(/^tree \(dsh-cmds /)
      expect(await run('tree', 'tree() { echo function; }')).toBe('function')
      const mine = tempDir({ 'tree.cmd': '@echo mine\r\n' })
      expect(await run('tree', `export PATH="${slashed(mine)};$PATH"`)).toBe('mine')
      expect(await run("tree --version", "alias tree='tree -a'; shopt -s expand_aliases")).toMatch(/^tree \(dsh-cmds /)
    })

    it('are listed as ours, unless the system has the command', async () => {
      const mine = tempDir({ [windows ? 'zip.exe' : 'zip']: '' })
      if (!windows) fs.chmodSync(path.join(mine, 'zip'), 0o755)
      vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': `export PATH='${slashed(mine)}${path.delimiter}${bare}'\n` }))
      const { entries } = await scanCommands(resolveConfig({ snapshotEnabled: false }), true)
      const of = (name: string) => entries.find(entry => entry.name === name)
      for (const name of DSH_CMDS_COMMANDS.filter(name => name !== 'zip')) expect(of(name), name).toMatchObject({ origin: 'new', active: 'builtin' })
      expect(of('rev')?.systemPath).toBeUndefined()
      expect(of('rev.exe')).toBeUndefined()
      expect(of('zip')).toMatchObject({ origin: 'sys', active: 'path' })
    }, 30_000)
  })

  it('are added to PATH in the form of the system', () => {
    expect(commandsPathSnippet("/home/o'neil/bin", 'linux')).toContain(`:/home/o'`)
    expect(commandsPathSnippet('C:\\Users\\me\\bin', 'win32')).toContain(';C:/Users/me/bin')
  })

  it.skipIf(resolveDshCmdsBinary() === undefined)('work, each of them', async () => {
    const cwd = tempDir({ 'hello.txt': 'hello\n' })
    const checks = {
      'tree --version | head -n 1': /^tree \(dsh-cmds /,
      'echo "6 * 7" | bc': /^42$/,
      'printf "abc\\n" | rev': /^cba$/,
      'printf "AB" | hd | head -n 1': /41 42/,
      'uuidgen': /^[0-9a-f-]{36}$/i,
      "FOO=bar envsubst <<< 'v=$FOO'": /^v=bar$/,
      'printf "gz\\n" | gzip -c | zcat': /^gz$/,
      'printf "zst\\n" | zstd -q | zstdcat': /^zst$/,
      'printf "xz\\n" | xz -q | xzcat': /^xz$/,
      'zip -q out.zip hello.txt && unzip -p out.zip': /^hello$/,
      'printf "AB" | xxd -p': /^4142$/,
      'free -h | grep -m1 Mem:': /^Mem:/,
    }
    // Ours first for once: the machine may have some of its own.
    const ours = `export PATH="${slashed(commandsDirOf(resolveDshCmdsBinary()!))}${path.delimiter}$PATH"\n`
    const { output } = await executeBash(ours + Object.keys(checks).join('\n'), { cwd, sessionKey: 'commands-spec' })
    const lines = output.trimEnd().split('\n')
    Object.entries(checks).forEach(([command, expected], i) => { expect(lines[i], command).toMatch(expected) })
  })
})
