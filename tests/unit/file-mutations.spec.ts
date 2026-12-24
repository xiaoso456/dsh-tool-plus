/**
 * The one exit for changes to user files: how it writes, the policy that may
 * refuse a change, and the retry on files another process briefly holds.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { createFileMutations, rawWrites, type MutationIntent } from '../../src/tools/bridge/file-mutations.ts'
import type { HeldFiles } from '../../src/tools/omp/tools/file-mutations.ts'
import { writeWithRetry } from '../../src/tools/bridge/write-retry.ts'
import { tempDir } from '../support/tool-fixtures.ts'

let dir: string
beforeEach(() => { dir = tempDir() })

const at = (name: string) => path.join(dir, name)
/** Run `change` with the files in `dir` held. */
const changing = (change: (files: HeldFiles) => Promise<void>, policy?: (intent: MutationIntent) => void) =>
  // Plenty of retries: on a busy machine the process that holds a file lets go late.
  createFileMutations(resolveConfig({ writeRetryCount: 10 }), policy).hold(['a.txt', 'b.bin', 'held.txt'].map(at), change)

describe('writes', () => {
  it('writes text into folders that do not exist yet, and bytes without leftovers', async () => {
    const bytes = new Uint8Array([0, 255, 13, 10, 0xef, 0xbb, 0xbf, 7])
    await changing(async (files) => {
      await files.writeText(at('deep/er/a.txt'), 'hi\n')
      await files.writeBytes(at('deep/a.bin'), bytes)
    })
    expect(fs.readFileSync(at('deep/er/a.txt'), 'utf8')).toBe('hi\n')
    expect(new Uint8Array(fs.readFileSync(at('deep/a.bin')))).toEqual(bytes)
    expect(fs.readdirSync(at('deep')).sort()).toEqual(['a.bin', 'er'])
  })

  it('removes a link but not what it points at, and fails on a missing file', async () => {
    fs.mkdirSync(at('real'))
    fs.symlinkSync(at('real'), at('alias'), 'junction') // needs no privilege on Windows
    await changing(files => files.remove(at('alias')))
    expect(fs.readdirSync(dir)).toEqual(['real'])
    await expect(changing(files => files.remove(at('nope.txt')))).rejects.toThrow()
  })
})

describe('policy', () => {
  it('is asked before every change, in-place ones included, and can refuse', async () => {
    const seen: MutationIntent[] = []
    await changing(async (files) => {
      await files.writeText(at('a.txt'), 'old')
      await files.writeBytes(at('b.bin'), new Uint8Array([1]))
      await files.admitInPlace(at('a.txt'))
      await files.remove(at('b.bin'))
    }, (intent) => { seen.push(intent) })
    expect(seen.map(intent => [intent.op, path.basename(intent.path)]))
      .toEqual([['write', 'a.txt'], ['write', 'b.bin'], ['in-place', 'a.txt'], ['remove', 'b.bin']])

    const refuse = () => { throw new Error('denied') }
    await expect(changing(files => files.writeText(at('a.txt'), 'new'), refuse)).rejects.toThrow('denied')
    await expect(changing(files => files.remove(at('a.txt')), refuse)).rejects.toThrow('denied')
    expect(fs.readFileSync(at('a.txt'), 'utf8')).toBe('old')
  })
})

describe('retry on a file in use', () => {
  const errno = (code: string) => Object.assign(new Error('busy'), { code })

  /** Fail with `error` the first `failures` times; report attempts and waits. */
  async function attempt(failures: number, retries: number, error: unknown = errno('EBUSY'), signal?: AbortSignal) {
    const waits: number[] = []
    let attempts = 0
    const thrown = await writeWithRetry(async () => { if (++attempts <= failures) throw error }, {
      retries, signal, sleep: async (ms) => { waits.push(ms) },
    }).then(() => undefined, (reason: unknown) => reason)
    return { attempts, waits, thrown }
  }

  it('repeats a write only when the file is in use, however deep the reason sits', async () => {
    const wrapped = new Error('wrapped', { cause: errno('EBUSY') })
    for (const [error, attempts] of [[errno('EBUSY'), 2], [wrapped, 2], [errno('EPERM'), 1], [errno('EACCES'), 1], [errno('ENOSPC'), 1]] as const) {
      expect((await attempt(1, 3, error)).attempts).toBe(attempts)
    }
  })

  it.runIf(process.platform === 'win32')('gets through once another process lets go, whichever way the file is written', async () => {
    for (const change of ['writeText', 'writeBytes', 'remove'] as const) {
      fs.writeFileSync(at('held.txt'), 'old')
      const holder = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${at('held.txt')}','Open','Read','None'); 'held'; Start-Sleep -Milliseconds 200; $f.Close()`])
      await once(holder.stdout, 'data')
      await changing(files => files[change](at('held.txt'), (change === 'writeBytes' ? Buffer.from('new') : 'new') as never))
      expect(fs.existsSync(at('held.txt')) ? fs.readFileSync(at('held.txt'), 'utf8') : 'gone').toBe(change === 'remove' ? 'gone' : 'new')
    }
  })

  it('waits longer each time and gives up with the original error', async () => {
    expect(await attempt(2, 3)).toEqual({ attempts: 3, waits: [50, 150], thrown: undefined })
    const error = errno('EBUSY')
    expect(await attempt(99, 5, error)).toEqual({ attempts: 6, waits: [50, 150, 400, 800, 1000], thrown: error })
  })

  it('does not repeat anything after an abort', async () => {
    expect((await attempt(1, 3, undefined, AbortSignal.abort())).attempts).toBe(1)
  })

  it('follows the settings', async () => {
    for (const [config, attempts] of [[{ writeRetryCount: 1 }, 2], [{ writeRetryEnabled: false }, 1]] as [Config, number][]) {
      const writeText = vi.fn(async () => { throw errno('EBUSY') })
      const { hold } = createFileMutations(resolveConfig(config), undefined, { ...rawWrites, writeText })
      await expect(hold([at('x')], files => files.writeText(at('x'), 'x'))).rejects.toThrow('busy')
      expect(writeText).toHaveBeenCalledTimes(attempts)
    }
  })
})
