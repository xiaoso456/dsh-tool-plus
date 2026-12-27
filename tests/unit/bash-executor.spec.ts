/** Real commands in the embedded shell: results, sessions, deadlines and cancellation. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { closeSessionShells, executeBash } from '../../src/tools/bash/bash-executor.ts'
import { tempDir } from '../support/tool-fixtures.ts'

let nextKey = 0
const freshKey = (): string => `executor-spec-${++nextKey}`

afterAll(() => { closeSessionShells('executor-spec-') })

describe('executeBash', () => {
  it('reports output and exit code; a failing command is still a completed run', async () => {
    expect(await executeBash('echo "$PROBE"; exit 3', { sessionKey: freshKey(), env: { PROBE: 'scoped' } }))
      .toMatchObject({ output: 'scoped\n', exitCode: 3, cancelled: false })
  })

  it('one key is one shell: directory and variables persist, and other keys do not see them', async () => {
    const sessionKey = freshKey()
    const dir = tempDir()
    await executeBash(`cd '${dir}' && export KEPT=yes`, { sessionKey })
    const same = await executeBash('echo "$KEPT"', { sessionKey })
    expect(same.output.trim()).toBe('yes')
    expect(fs.realpathSync.native(same.workingDir!)).toBe(dir)
    expect((await executeBash('echo "[$KEPT]"', { sessionKey: freshKey() })).output.trim()).toBe('[]')
  })

  it('overlapping calls on one key do not wait for or kill each other', async () => {
    const sessionKey = freshKey()
    const finished: string[] = []
    const [slow, fast] = await Promise.all([
      executeBash('sleep 0.6; echo slow', { sessionKey }).finally(() => finished.push('slow')),
      executeBash('echo fast', { sessionKey }).finally(() => finished.push('fast')),
    ])
    expect([slow.output.trim(), fast.output.trim()]).toEqual(['slow', 'fast'])
    expect(finished).toEqual(['fast', 'slow'])
  })

  it('a call that overlaps another starts from the state of the shell, and what it sets is kept', async () => {
    const sessionKey = freshKey()
    const run = async (command: string) => (await executeBash(command, { sessionKey })).output.trim()
    await run('export BEFORE=1; greet() { echo hello; }')
    const slow = executeBash('sleep 1.5; export SLOW=1 BOTH=slow', { sessionKey })
    await sleep(200)
    expect(await run('greet; echo "[$BEFORE$SLOW]"; export FIRST=1 BOTH=first')).toBe('hello\n[1]')
    // The one after it sees that already, although the slow one still holds the shell.
    expect(await run('echo "[$FIRST$SLOW]"')).toBe('[1]')
    expect((await slow).fork).toBeUndefined()
    expect(await run('echo "$BEFORE $FIRST $SLOW $BOTH"')).toBe('1 1 1 slow')
  })

  it('wraps a command in `bash -c` without changing what it says', async () => {
    const result = await executeBash(`printf '%s' "it's \\$HOME"`, { sessionKey: freshKey(), useShellCommandWrapper: true })
    expect(result.output).toBe("it's $HOME")
  })

  it('keeps both ends of a long output and the whole of it on disk', async () => {
    const artifactPath = path.join(tempDir(), 'full.log')
    const result = await executeBash('seq 1 200000', { sessionKey: freshKey(), spillThreshold: 51_200, headBytes: 20_480, artifactPath })
    expect(result).toMatchObject({ truncated: true, spillPath: artifactPath })
    expect(result.output.startsWith('1\n2\n')).toBe(true)
    expect(result.output.trimEnd().endsWith('200000')).toBe(true)
    expect(result.output.length).toBeLessThan(60_000)
    expect(fs.readFileSync(artifactPath, 'utf8').trimEnd().split('\n')).toHaveLength(200_000)
  })
})

describe('the start of a session shell', () => {
  afterEach(() => { vi.unstubAllEnvs() })
  /** A shell whose init script does `script`. */
  const withInit = (script: string) => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': script }))
    const sessionKey = freshKey()
    return (command: string, options = {}) => executeBash(command, { sessionKey, initScriptEnabled: true, ...options })
  }

  it('the first calls of a session may overlap: they share its shell, and all they set is kept', async () => {
    const run = withInit('export FROM_INIT=yes')
    const names = ['A', 'B', 'C', 'D', 'E', 'F']
    const results = await Promise.all(names.map(name => run(`export ${name}=${name}; echo "$FROM_INIT"`)))
    expect(results.map(({ output, fork }) => [output.trim(), fork?.carried ?? true])).toEqual(names.map(() => ['yes', true]))
    expect((await run('echo "$A$B$C$D$E$F"')).output.trim()).toBe('ABCDEF')
  })

  it('is not held up by a first command that runs long', async () => {
    const run = withInit('export FROM_INIT=yes')
    const finished: string[] = []
    const long = run('sleep 1.5').finally(() => finished.push('long'))
    expect((await run('echo "$FROM_INIT"').finally(() => finished.push('quick'))).output.trim()).toBe('yes')
    await long
    expect(finished).toEqual(['quick', 'long'])
  })

  it('a call stopped or out of time meanwhile ends alone; the others get the shell', async () => {
    const run = withInit('sleep 2; export FROM_INIT=yes')
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 300)
    const since = performance.now()
    const at = async (result: ReturnType<typeof run>) => ({ ...await result, after: performance.now() - since })
    const [stopped, late, patient] = await Promise.all([
      at(run('echo no', { signal: abort.signal })),
      at(run('echo no', { timeout: 1_000 })),
      at(run('echo "$FROM_INIT"', { timeout: 20_000 })),
    ])
    expect(stopped).toMatchObject({ cancelled: true, exitCode: undefined })
    expect(stopped.timedOut).not.toBe(true)
    expect(late).toMatchObject({ cancelled: true, timedOut: true })
    expect(Math.max(stopped.after, late.after)).toBeLessThan(1_900)
    expect(patient).toMatchObject({ output: 'yes\n', exitCode: 0 })
  }, 30_000)

  it('counts towards the time a command has', async () => {
    const run = withInit('sleep 1')
    const since = performance.now()
    expect(await run('sleep 10', { timeout: 2_000 })).toMatchObject({ timedOut: true })
    expect(performance.now() - since).toBeLessThan(2_900)
  }, 30_000)

  it.each(['exit 3', 'false', 'no-such-command', 'kill -INT $', 'set -e; false'])('an init script that ends in `%s` leaves working shells', async (script) => {
    const run = withInit(script)
    const results = await Promise.all([1, 2, 3].map(n => run(`echo ${n}`)))
    expect(results.map(({ output }) => output.trim())).toEqual(['1', '2', '3'])
    expect((await run('echo after')).output.trim()).toBe('after')
  })

  it('a session closed meanwhile does not take its commands along', async () => {
    const run = withInit('sleep 0.5; export FROM_INIT=yes')
    const pending = run('echo "$FROM_INIT"')
    await sleep(100)
    closeSessionShells('executor-spec-')
    expect((await pending).output.trim()).toBe('yes')
    expect((await run('echo "$FROM_INIT"')).output.trim()).toBe('yes')
  })
})

describe('interruption', () => {
  it('a deadline keeps what was printed, is reported as such, and leaves the session as it was', async () => {
    const sessionKey = freshKey()
    await executeBash('export KEPT=yes', { sessionKey })
    const result = await executeBash('for i in $(seq 1 40); do echo "line$i"; sleep 0.08; done', { sessionKey, timeout: 1_500 })
    expect(result).toMatchObject({ timedOut: true, cancelled: true, exitCode: undefined })
    expect(result.output).toContain('line1\n')
    expect(result.output).not.toContain('line40')
    expect((await executeBash('echo "$KEPT"', { sessionKey })).output.trim()).toBe('yes')
  }, 30_000)

  it('zero means no deadline', async () => {
    const result = await executeBash('sleep 1.2 && echo done', { sessionKey: freshKey(), timeout: 0 })
    expect(result).toMatchObject({ exitCode: 0, cancelled: false, output: 'done\n' })
  }, 15_000)

  it('an abort is not a timeout, and does not wait for the command', async () => {
    const sessionKey = freshKey()
    await executeBash('export KEPT=yes', { sessionKey })
    const abort = new AbortController()
    const run = executeBash('sleep 20', { sessionKey, timeout: 60_000, signal: abort.signal })
    setTimeout(() => abort.abort(), 200)
    const result = await run
    expect(result.cancelled).toBe(true)
    expect(result.timedOut).not.toBe(true)
    // At once, while the stopped one may still be on its way out, and after it has gone.
    for (const wait of [0, 1_500]) {
      await sleep(wait)
      expect((await executeBash('echo "$KEPT"', { sessionKey })).output.trim()).toBe('yes')
    }
  }, 10_000)
})
