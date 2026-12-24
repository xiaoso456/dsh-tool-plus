/** Real commands in the embedded shell: results, sessions, deadlines and cancellation. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { closeSessionShells, createWarmShell, executeBash } from '../../src/tools/bash/bash-executor.ts'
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
    const [slow, fast] = await Promise.all([
      executeBash('sleep 0.6; echo slow', { sessionKey }),
      executeBash('echo fast', { sessionKey }),
    ])
    expect([slow.output.trim(), fast.output.trim()]).toEqual(['slow', 'fast'])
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

  it('runs a job on a leased warm shell once', async () => {
    const warmShell = (await createWarmShell({}))!
    const sessionKey = `${freshKey()}:async:1`
    expect((await executeBash('export LEFT=over; echo leased', { sessionKey, warmShell })).output).toContain('leased')
    expect((await executeBash('echo "[$LEFT]"', { sessionKey })).output.trim()).toBe('[]')
    await warmShell.abort()
  })
})

describe('interruption', () => {
  it('a deadline keeps what was printed, is reported as such, and leaves the session usable', async () => {
    const sessionKey = freshKey()
    const result = await executeBash('for i in $(seq 1 40); do echo "line$i"; sleep 0.08; done', { sessionKey, timeout: 1_500 })
    expect(result).toMatchObject({ timedOut: true, cancelled: true, exitCode: undefined })
    expect(result.output).toContain('line1\n')
    expect(result.output).not.toContain('line40')
    expect((await executeBash('echo alive', { sessionKey })).output).toContain('alive')
  }, 30_000)

  it('zero means no deadline', async () => {
    const result = await executeBash('sleep 1.2 && echo done', { sessionKey: freshKey(), timeout: 0 })
    expect(result).toMatchObject({ exitCode: 0, cancelled: false, output: 'done\n' })
  }, 15_000)

  it('an abort is not a timeout, and does not wait for the command', async () => {
    const abort = new AbortController()
    const run = executeBash('sleep 20', { sessionKey: freshKey(), timeout: 60_000, signal: abort.signal })
    setTimeout(() => abort.abort(), 200)
    const result = await run
    expect(result.cancelled).toBe(true)
    expect(result.timedOut).not.toBe(true)
  }, 10_000)
})
