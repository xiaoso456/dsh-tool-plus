/**
 * The bash tool between the model and the executor: which directory, deadline
 * and environment a call ends up with, and what the model reads back. The
 * executor is a recording stand-in; real shells are `bash-executor.spec.ts`
 * and `boot/composition.spec.ts`.
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BashExecutorOptions, BashResult } from '../../src/tools/bash/bash-executor.ts'
import { extractCdWorkdir } from '../../src/tools/bash/cd-workdir.ts'
import { bashToolDescription } from '../../src/tools/bash/description.ts'
import { isBackgroundStart, renderBackgroundStart, renderBashResult } from '../../src/tools/bash/render.ts'
import { resolveDeadline, timeoutDetails } from '../../src/tools/bash/timeout-meta.ts'
import type { BashForegroundOutput } from '../../src/tools/bash/types.ts'
import { resolveConfig } from '../../src/config/settings.ts'
import { resolveWindowsTempDir } from '../../src/tools/shared/windows-tmp-path.ts'
import { mountPlugin, pluginHost } from '../support/plugin-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const { runs, results, createWarmShell } = vi.hoisted(() => ({
  runs: [] as Array<{ command: string } & BashExecutorOptions>,
  results: [] as Array<Partial<BashResult>>,
  createWarmShell: vi.fn(async (): Promise<unknown> => null),
}))

vi.mock('../../src/tools/bash/bash-executor.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  createWarmShell,
  executeBash: async (command: string, options: BashExecutorOptions) => {
    runs.push({ command, ...options })
    return {
      output: `ran: ${command}`, exitCode: 0, cancelled: false, truncated: false,
      totalLines: 1, totalBytes: 9, outputLines: 1, outputBytes: 9,
      ...results.shift(),
    }
  },
}))

beforeEach(() => {
  runs.length = 0
  results.length = 0
  createWarmShell.mockReset().mockResolvedValue(null)
})

const windows = process.platform === 'win32'
const FOREGROUND = { autoBackgroundMs: 0 }
const WINDOWED = { autoBackgroundMs: 60_000 }

describe('deadline', () => {
  const limits = { defaultTimeoutMs: 300_000, maxTimeoutMs: 600_000 }

  it.each([
    [undefined, 300_000, 'omitted: the default'],
    [0, 0, 'zero: none'],
    [12, 12_000, 'seconds'],
    [0.0001, 1_000, 'tiny: the floor, never "none"'],
    [9_999, 600_000, 'too long: the cap'],
  ])('%s → %i ms (%s)', (seconds, effectiveMs) => {
    expect(resolveDeadline(seconds, limits).effectiveMs).toBe(effectiveMs)
  })

  it('a cap below the floor still leaves the floor', () => {
    expect(resolveDeadline(60, { ...limits, maxTimeoutMs: 10 }).effectiveMs).toBe(1_000)
  })

  it.each([
    ['foreground', FOREGROUND, {}],
    ['windowed', WINDOWED, {}],
    ['background', FOREGROUND, { async: true }],
  ])('%s calls hand it to the executor and name a clamped one once', async (_label, config, args) => {
    const host = await pluginHost({ ...config, maxTimeoutMs: 5_000 })
    const conversation = host.conversation()
    const { text } = await conversation.bash('echo hi', { timeout: 60, ...args })
    expect(runs[0]).toMatchObject({ command: 'echo hi', timeout: 5_000 })
    expect(text.match(/\[Timeout clamped to 5s \(requested 60s\)\.\]/g)).toHaveLength(1)
    await conversation.bash('echo hi', { timeout: 0, ...args })
    expect(runs[1]!.timeout).toBe(0)
  })
})

describe('leading `cd <dir> &&`', () => {
  it.each([
    ['cd x && ls', 'x', 'ls'],
    ['cd x&&ls', 'x', 'ls'],
    ['cd x && cd y && ls', 'x', 'cd y && ls'],
    ['cd "a b" && ls', 'a b', 'ls'],
    ['cd \'a&&b\' && ls', 'a&&b', 'ls'],
    ['cd a\\ b && ls', 'a b', 'ls'],
    ['cd ~ && ls', '/home/u', 'ls'],
    ['cd ~/proj && make', '/home/u/proj', 'make'],
  ])('%s is taken as the working directory', (command, workdir, rest) => {
    expect(extractCdWorkdir(command, '/home/u')).toEqual({ workdir, command: rest })
  })

  it.each([
    'cd', 'cd x; ls', 'cd a b && ls', 'VAR=1 cd x && ls', 'pushd x && ls',
    'cd $(pwd) && ls', 'cd `pwd` && ls', 'cd /tmp 2>/dev/null && ls',
  ])('%s is left to the shell', (command) => {
    expect(extractCdWorkdir(command)).toBeNull()
  })
})

describe('working directory', () => {
  const run = async (command: string, args: Record<string, unknown> = {}, cwd?: string) =>
    (await pluginHost(FOREGROUND)).conversation(cwd).bash(command, args)

  it.each([
    ['~', os.homedir()],
    [process.cwd().replace(/\\/g, '/'), process.cwd().replace(/\\/g, '/')],
    ['src', path.resolve('src')],
  ])('%s works as `cwd` and as a leading cd', async (target, expected) => {
    await run('pwd', { cwd: target })
    await run(`cd "${target}" && pwd`.replace('"~"', '~'))
    expect(runs.map(({ command, cwd }) => ({ command, cwd }))).toEqual([
      { command: 'pwd', cwd: expected },
      { command: 'pwd', cwd: expected },
    ])
  })

  it.skipIf(!windows)('takes Git Bash spellings of a Windows path', async () => {
    const cwd = process.cwd()
    await run('pwd', { cwd: `/${cwd[0]!.toLowerCase()}${cwd.slice(2).replace(/\\/g, '/')}` })
    const inTemp = fs.mkdtempSync(path.join(resolveWindowsTempDir(), 'tool-plus-cwd-'))
    try {
      await run('pwd', { cwd: `/tmp/${path.basename(inTemp)}` })
      expect(runs.map(({ cwd }) => cwd)).toEqual([cwd, inTemp])
    } finally {
      fs.rmdirSync(inTemp)
    }
  })

  it('refuses a directory that is not there instead of letting the shell fail', async () => {
    const dir = tempDir({ 'file.txt': '' })
    expect((await run('pwd', { cwd: path.join(dir, 'missing') })).text).toContain('Working directory does not exist')
    expect((await run('pwd', { cwd: path.join(dir, 'file.txt') })).text).toContain('Working directory is not a directory')
    expect(runs).toHaveLength(0)
  })

  it('follows the shell, and a deleted one can be left with an absolute path', async () => {
    const [start, next, live] = [tempDir(), tempDir(), tempDir()]
    const conversation = (await pluginHost(FOREGROUND)).conversation(start)
    results.push({ workingDir: next }, { workingDir: live })
    await conversation.bash('somewhere-else')
    fs.rmdirSync(next)

    const stuck = await conversation.bash('pwd')
    expect(stuck).toMatchObject({ isError: true, text: expect.stringContaining(`Session working directory does not exist: ${next}`) })
    await conversation.bash(`cd "${live}" && pwd`)
    await conversation.bash('pwd')
    expect(runs.map(({ cwd }) => cwd)).toEqual([start, live, live])
  })
})

describe('environment', () => {
  it.each([['foreground', FOREGROUND], ['windowed', WINDOWED]])('%s calls build the shell the settings describe', async (_label, config) => {
    const off = { minimizerEnabled: false, snapshotEnabled: false, bashInitEnabled: false, rmSafe: false, nonInteractiveEnv: false }
    await (await pluginHost({ ...config, ...off })).conversation().bash('true')
    await (await pluginHost(config)).conversation().bash('true')
    expect(runs[0]).toMatchObject({ minimizerEnabled: false, snapshotEnabled: false, initScriptEnabled: false, rmSafe: false, nonInteractiveEnv: false })
    expect(runs[1]).toMatchObject({ minimizerEnabled: true, snapshotEnabled: true, initScriptEnabled: true, rmSafe: true, nonInteractiveEnv: true })
    expect(runs[1]!.env).toMatchObject({ DSH_SHELL: '1' })
  })

  it.each([['foreground', FOREGROUND], ['windowed', WINDOWED]])('%s calls say when `rm` is not the safe one', async (_label, config) => {
    results.push({ rmSafeInjectionFailed: true })
    const result = await (await pluginHost(config)).conversation().bash('rm x')
    expect(result).toMatchObject({ isError: false, text: expect.stringContaining('rm deletes permanently') })
  })

  it('a call that outlives a plugin reload still runs, without DSH_* once that service is gone', async () => {
    const host = await mountPlugin(FOREGROUND)
    const { agent } = host.conversation()
    const tool = host.ctx.tools.get('bash', agent)!
    const exec = { signal: new AbortController().signal, agent } as never
    await host.plugin.dispose()
    await tool.execute({ command: 'after reload' }, exec)
    await host.shellEnv.dispose()
    await tool.execute({ command: 'without service' }, exec)
    expect(runs.map(({ command, env }) => [command, env?.DSH_SHELL])).toEqual([['after reload', '1'], ['without service', undefined]])
    await host.dispose()
  })
})

describe('warm shells', () => {
  const shell = () => ({ abort: vi.fn(async () => undefined) })

  it('the second job of a session leases the shell warmed after the first', async () => {
    const warmed = shell()
    createWarmShell.mockResolvedValueOnce(warmed)
    const conversation = (await pluginHost({ ...WINDOWED, warmShellEnabled: true, warmShellCount: 1 })).conversation()
    await conversation.bash('first')
    await vi.waitFor(() => expect(createWarmShell).toHaveBeenCalled())
    await conversation.bash('second')
    expect(runs.map(({ warmShell }) => warmShell)).toEqual([undefined, warmed])
  })

  it('none are made when the pool is off', async () => {
    await (await pluginHost({ ...WINDOWED, warmShellEnabled: false })).conversation().bash('only')
    expect(createWarmShell).not.toHaveBeenCalled()
  })
})

describe('result text', () => {
  const settled = (over: Partial<BashForegroundOutput>, output: Partial<BashForegroundOutput['output']> = {}): string =>
    renderBashResult({
      kind: 'foreground', exitCode: 0, timedOut: false, aborted: false, wallTimeMs: 1_234,
      ...over,
      output: { text: 'body\n', truncated: false, ...output },
    })

  it('ends with the marker the host parses, and only when something went wrong', () => {
    expect(settled({})).toBe('body\n\n[took 1.23s]')
    expect(settled({ wallTimeMs: 999 })).toBe('body\n')
    expect(settled({ exitCode: 3 })).toMatch(/\n\[exit code: 3\]$/)
    const timeout = timeoutDetails({ requestedMs: 5_000, effectiveMs: 5_000 })
    expect(settled({ exitCode: null, timedOut: true, ...timeout })).toMatch(/\n\[Command timed out after 5 seconds\]$/)
  })

  it('a hand-off is told from a finished run, in sessions of earlier versions too', () => {
    const started = renderBackgroundStart('bash-1', 'so far\n', timeoutDetails({ requestedMs: 60_000, effectiveMs: 5_000 }))
    expect(started).toBe('so far\n\n[Timeout clamped to 5s (requested 60s).]\n\n[backgrounded as job bash-1, deadline 5s total; result arrives as follow-up; never poll]')
    expect(isBackgroundStart(started)).toBe(true)
    expect(isBackgroundStart('Backgrounded as job bash-1; result will be delivered automatically when it finishes.')).toBe(true)
    expect(isBackgroundStart(settled({}, { text: started }))).toBe(false)
  })

  it.each<[string, Partial<BashForegroundOutput>, Partial<BashForegroundOutput['output']>, string]>([
    ['nothing printed', {}, { text: '' }, '(no output)'],
    ['raw stream kept', {}, { spillPath: 'tmp/raw.log' }, '[full raw stream saved: tmp/raw.log]'],
    ['minimized', { minimized: { filter: 'git', inputBytes: 12_345, outputBytes: 42 } }, { originalSpillPath: 'tmp/o.log' },
      '[output minimized by git: 12.1KB → 42B; original saved to tmp/o.log]'],
    ['truncated, nowhere to look', {}, { truncated: true }, 'Full output: (unavailable)]'],
  ])('%s', (_label, over, output, notice) => {
    expect(settled(over, output)).toContain(notice)
  })

  it('says which lines were dropped from the middle and where to read them', () => {
    const text = settled({}, {
      truncated: true, spillPath: 'tmp/full.log',
      totalLines: 214, totalBytes: 90_000, outputLines: 81, outputBytes: 41_000, elidedLines: 133, elidedBytes: 49_000,
    })
    expect(text).toContain('Showing lines 1-40 and 175-214 of 214')
    expect(text).toContain('Full output: tmp/full.log]')
    expect(text).toContain('"tmp/full.log:<start>-<end>"')
  })
})

describe('description', () => {
  const describe_ = (over = {}) => bashToolDescription(resolveConfig({ ...WINDOWED, ...over }))

  it('names the deadline that applies when `timeout` is omitted', () => {
    expect(describe_({ maxTimeoutMs: 60_000 })).toContain('(default 60s)')
    expect(describe_({ defaultTimeoutMs: 0 })).toContain('No deadline applies by default')
  })

  it('does not mention `async` when the schema has no such parameter', () => {
    expect(describe_()).toContain('`async`')
    expect(describe_({ enableRunInBackground: false })).not.toMatch(/`async`|job id/)
  })
})
