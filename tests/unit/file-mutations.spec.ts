/**
 * The one exit for changes to user files: both backends on a real disk, the
 * policy seam a sandbox would plug into, and the retry on files another process
 * briefly holds.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { createFileMutations, mutationsOver, nativeBackend, type MutationIntent } from '../../src/tools/bridge/file-mutations.ts'
import { isNativeWriteContention, isReplaceFileContention, writeWithRetry } from '../../src/tools/bridge/write-retry.ts'
import { executeEditTool } from '../../src/tools/edit/adapter/index.ts'
import { executeWriteTool } from '../../src/tools/write/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

let ctx: Context
let dir: string

beforeAll(async () => {
  ctx = new Context()
  await ctx.plugin(LocalFileSystem)
})
afterAll(async () => { await ctx.fiber.dispose() })
beforeEach(() => { dir = tempDir() })

const at = (name: string) => path.join(dir, name)
const mutationsWith = (config: Config, policy?: (intent: MutationIntent) => void) =>
  createFileMutations(ctx, execFor(dir), resolveConfig(config), policy)

describe.each(['dsh', 'native'] as const)('%s backend', (writeBackend) => {
  const mutations = () => mutationsWith({ writeBackend })

  it('writes text into folders that do not exist yet, and bytes without leftovers', async () => {
    const bytes = new Uint8Array([0, 255, 13, 10, 0xef, 0xbb, 0xbf, 7])
    await mutations().writeText(at('deep/er/a.txt'), 'hi\n')
    await mutations().writeBytes(at('deep/a.bin'), bytes)
    expect(fs.readFileSync(at('deep/er/a.txt'), 'utf8')).toBe('hi\n')
    expect(new Uint8Array(fs.readFileSync(at('deep/a.bin')))).toEqual(bytes)
    expect(fs.readdirSync(at('deep')).sort()).toEqual(['a.bin', 'er'])
  })

  it('removes a link but not what it points at, and fails on a missing file', async () => {
    fs.mkdirSync(at('real'))
    fs.symlinkSync(at('real'), at('alias'), 'junction') // needs no privilege on Windows
    await mutations().remove(at('alias'))
    expect(fs.readdirSync(dir)).toEqual(['real'])
    await expect(mutations().remove(at('nope.txt'))).rejects.toThrow()
  })

  it('is the one edit and write use', async () => {
    const hostWrites = vi.spyOn(ctx.fs, 'writeText')
    const cfg = resolveConfig({ writeBackend })
    await executeWriteTool(execFor(dir), cfg, { path: 'a.txt', content: 'old\n' }, ctx)
    await executeEditTool(execFor(dir), cfg, { path: 'a.txt', old_string: 'old', new_string: 'new' }, ctx)
    expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('new\n')
    expect(hostWrites).toHaveBeenCalledTimes(writeBackend === 'dsh' ? 2 : 0)
    hostWrites.mockRestore()
  })
})

describe('policy', () => {
  it('is asked before every change, in-place ones included, and can refuse', async () => {
    const seen: MutationIntent[] = []
    const watched = mutationsWith({}, (intent) => { seen.push(intent) })
    await watched.writeText(at('a.txt'), 'old')
    await watched.writeBytes(at('b.bin'), new Uint8Array([1]))
    await watched.admitInPlace(at('a.txt'))
    await watched.remove(at('b.bin'))
    expect(seen.map(intent => [intent.op, path.basename(intent.path)]))
      .toEqual([['write', 'a.txt'], ['write', 'b.bin'], ['in-place', 'a.txt'], ['remove', 'b.bin']])

    const refusing = mutationsWith({}, () => { throw new Error('denied') })
    await expect(refusing.writeText(at('a.txt'), 'new')).rejects.toThrow('denied')
    await expect(refusing.remove(at('a.txt'))).rejects.toThrow('denied')
    expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('old')
  })

  // Without it the host falls back to its default mode and refuses the write.
  it('the host\'s own per-call sandbox policy travels with the write', async () => {
    const writeText = vi.fn(async (..._args: unknown[]) => {})
    const host = (sandboxMode?: string) => ({
      fs: { sandboxMode, resolve: async (p: string) => ({ path: p }), writeText },
      get: () => ({ resolve: (request: any) => ({ mode: 'workspace-write', workspaceRoot: request.session.header.cwd }) }),
    }) as never
    for (const mode of ['workspace-write', undefined]) {
      await createFileMutations(host(mode), execFor(dir), resolveConfig({})).writeText(at('a.txt'), 'x')
    }
    expect(writeText.mock.calls.map(args => args[4])).toEqual([{ mode: 'workspace-write', workspaceRoot: dir }, undefined])
  })
})

describe('retry on a file in use', () => {
  const replaceFailed = (code: number) => new Error(`cannot write: ReplaceFileW EIO (Win32 ${code}): x`)
  const errno = (code: string) => Object.assign(new Error('busy'), { code })

  /** Fail with `error` the first `failures` times; report attempts and waits. */
  async function attempt(failures: number, retries: number, error: unknown = errno('EBUSY'), signal?: AbortSignal) {
    const waits: number[] = []
    let attempts = 0
    const thrown = await writeWithRetry(async () => { if (++attempts <= failures) throw error }, {
      retries, signal, isRetryable: isNativeWriteContention, sleep: async (ms) => { waits.push(ms) },
    }).then(() => undefined, (reason: unknown) => reason)
    return { attempts, waits, thrown }
  }

  it('only errors that leave the original file intact count as "in use"', () => {
    // 1176/1177 fail while the new file is moved into place: repeating them can lose it.
    expect([1175, 32, 1176, 1177, 5].filter(code => isReplaceFileContention(replaceFailed(code)))).toEqual([1175, 32])
    expect(['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].filter(code => isNativeWriteContention(errno(code)))).toEqual(['EBUSY'])
    expect(isNativeWriteContention(new Error('wrapped', { cause: errno('EBUSY') }))).toBe(true)
  })

  it('waits longer each time and gives up with the original error', async () => {
    expect(await attempt(2, 3)).toEqual({ attempts: 3, waits: [50, 150], thrown: undefined })
    const error = errno('EBUSY')
    expect(await attempt(99, 5, error)).toEqual({ attempts: 6, waits: [50, 150, 400, 800, 1000], thrown: error })
  })

  it('does not repeat other errors, or anything after an abort', async () => {
    expect((await attempt(1, 3, errno('EPERM'))).attempts).toBe(1)
    expect((await attempt(1, 3, undefined, AbortSignal.abort())).attempts).toBe(1)
  })

  it('follows the settings', async () => {
    for (const [config, attempts] of [[{ writeRetryCount: 1 }, 2], [{ writeRetryEnabled: false }, 1]] as [Config, number][]) {
      const writeText = vi.fn(async () => { throw errno('EBUSY') })
      await expect(mutationsOver({ ...nativeBackend, writeText }, resolveConfig(config)).writeText(at('x'), 'x')).rejects.toThrow('busy')
      expect(writeText).toHaveBeenCalledTimes(attempts)
    }
  })
})
