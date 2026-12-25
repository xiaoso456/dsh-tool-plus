/** What happens to long output: the sink's windows and its file on disk, the job report's truncation, and cleaning up afterwards. */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { OutputTruncateConfig } from '../../src/config/settings.ts'
import { getOrCreateSnapshot, sweepStaleSnapshots } from '../../src/tools/bash/shell-snapshot.ts'
import { allocateSpillFile, saveOriginalText, sweepStaleSpillFiles } from '../../src/tools/bash/spill.ts'
import { applyConfiguredTruncation } from '../../src/tools/bash/truncate.ts'
import { OutputSink } from '../../src/tools/omp/session/streaming-output.ts'
import { ensureArtifactsDir, sweepStaleArtifacts } from '../../src/tools/shared/artifacts.ts'
import { tempDir } from '../support/tool-fixtures.ts'

describe('OutputSink', () => {
  it('keeps head and tail inside the budget and mirrors the whole stream to disk', async () => {
    const artifactPath = path.join(tempDir(), 'mirror.log')
    const sink = new OutputSink({ spillThreshold: 10_000, headBytes: 8_000, artifactPath })
    const lines = Array.from({ length: 60 }, (_, i) => `${i} ${'x'.repeat(990)}\n`)
    for (const line of lines) sink.push(line)
    const summary = await sink.dump()
    expect(summary).toMatchObject({ truncated: true, artifactPath })
    expect(summary.output).toMatch(/^0 x/)
    expect(summary.output).toContain('\n59 x')
    expect(Buffer.byteLength(summary.output)).toBeLessThan(11_000)
    expect(fs.readFileSync(artifactPath, 'utf8')).toBe(lines.join(''))
  })

  it('keeps the order when a wide character straddles the end of the head', async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `${String(i).padStart(3, '0')}中文输出\n`)
    for (const headBytes of [1_000, 1_001, 1_002]) {
      const sink = new OutputSink({ spillThreshold: 4_000, headBytes })
      for (const line of lines) sink.push(line)
      const head = (await sink.dump()).output.split('\n[')[0]!
      expect(lines.join('').startsWith(head), head.slice(-20)).toBe(true)
    }
  })

  it('writes no file for output that fits, and survives one it cannot write', async () => {
    const small = path.join(tempDir(), 'small.log')
    const fits = new OutputSink({ spillThreshold: 4_096, artifactPath: small })
    fits.push('small\n')
    expect((await fits.dump()).artifactPath).toBeUndefined()
    expect(fs.existsSync(small)).toBe(false)

    const blocked = new OutputSink({ spillThreshold: 8, artifactPath: tempDir() })
    blocked.push(`${'x'.repeat(64)}\n`)
    expect((await blocked.dump()).output).toContain('x')
  })

  it('a progress bar becomes lines, not one long one', async () => {
    const sink = new OutputSink({ spillThreshold: 50_000 })
    sink.push('10%\r50%\r100%\rDone\n')
    expect((await sink.dump()).output.split('\n').filter(Boolean)).toEqual(['10%', '50%', '100%', 'Done'])
  })
})

describe('the report of a settled job', () => {
  const rows = Array.from({ length: 26 }, (_, i) => `row-${i}-${'x'.repeat(8)}`).join('\n')
  const policy = (strategy: 'bytes' | 'lines', mode: 'head' | 'tail' | 'middle'): OutputTruncateConfig => ({
    strategy, triggerBytes: 400, triggerLines: 10,
    bytes: { mode, headBytes: 48, tailBytes: 48 },
    lines: { mode, headLines: 2, tailLines: 2 },
  })

  it.each([
    ['bytes', 'head', true, false], ['bytes', 'tail', false, true], ['bytes', 'middle', true, true],
    ['lines', 'head', true, false], ['lines', 'tail', false, true], ['lines', 'middle', true, true],
  ] as const)('by %s, keeping the %s', (strategy, mode, first, last) => {
    const text = applyConfiguredTruncation(rows, 'tmp/full.log', policy(strategy, mode))
    expect(text.includes('row-0-')).toBe(first)
    expect(text.includes('row-25-')).toBe(last)
    expect(text).not.toContain('row-12-')
    expect(text).toMatch(new RegExp(`\\[Output truncated \\(${mode}\\): kept \\d+/(405 bytes|26 lines)\\. Full output: tmp/full\\.log\\]$`))
  })

  it('is left alone below the trigger', () => {
    for (const text of ['', 'short']) expect(applyConfiguredTruncation(text, undefined, policy('bytes', 'middle'))).toBe(text)
  })
})

describe('files left behind', () => {
  const age = (file: string): void => {
    const old = new Date(Date.now() - 25 * 60 * 60 * 1_000)
    fs.utimesSync(file, old, old)
  }

  it('spill files go after a day, including those of older versions', () => {
    const [stale, fresh] = [allocateSpillFile()!, saveOriginalText('original\n')!]
    const legacy = path.join(os.tmpdir(), 'dsh-bash-ab12cd34.log')
    for (const file of [stale, legacy]) {
      fs.writeFileSync(file, '')
      age(file)
    }
    sweepStaleSpillFiles()
    expect([stale, legacy, fresh].map(file => fs.existsSync(file))).toEqual([false, false, true])
    expect(fs.readFileSync(fresh, 'utf8')).toBe('original\n')
    fs.rmSync(fresh)
  })

  it('so do shell snapshots, unless a shell has just started from one', async () => {
    const make = async (line: string) => (await getOrCreateSnapshot('bash', {}, { captureUserRc: false, additions: [line] }))!
    const [idle, used] = [await make('IDLE=1'), await make('USED=1')]
    for (const file of [idle, used]) age(file)
    expect(await make('USED=1')).toBe(used)
    sweepStaleSnapshots()
    expect([idle, used].map(file => fs.existsSync(file))).toEqual([false, true])
    const again = await make('IDLE=1')
    expect(fs.readFileSync(again, 'utf8')).toContain('IDLE=1')
    for (const file of [again, used]) fs.rmSync(file)
  })

  it('so do artifacts, but never a directory a live session was just given', () => {
    const [used, idle, live] = ['sweep:used', 'sweep:idle', 'sweep:live'].map(id => ensureArtifactsDir(id)!)
    const [stale, fresh] = [path.join(used!, 'stale.txt'), path.join(used!, 'fresh.txt')]
    for (const file of [stale, fresh]) fs.writeFileSync(file, '')
    age(stale)
    age(idle!)
    sweepStaleArtifacts()
    expect([stale, fresh, idle!, live!].map(file => fs.existsSync(file))).toEqual([false, true, false, true])
    for (const dir of [used, live]) fs.rmSync(dir!, { recursive: true })
  })
})
