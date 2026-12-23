/**
 * The Node stand-in for the `Bun` global, where its behaviour differs from the
 * obvious Node call and OMP code depends on the difference. That every member
 * the bundle uses exists is checked in packaging-artifacts.spec.ts.
 */
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { $which, sanitizeText, WhichCachePolicy } from '@oh-my-pi/pi-utils'
import { bunSpawn } from '../../src/tools/shared/bun-shim.ts'
import { tempDir } from '../support/tool-fixtures.ts'

/** Installed by tests/vitest-setup.ts, as the plugin installs it before loading OMP code. */
const bun = (globalThis as any).Bun

/** Output captured from real Bun: OSC 8 links, private CSI, DCS, unterminated OSC and so on. */
const ansiBaseline: Array<{ name: string; input: string; stripped: string; sanitized: string }> =
  JSON.parse(fs.readFileSync(fileURLToPath(new URL('../fixtures/baseline-bun.json', import.meta.url)), 'utf8'))

it.each(ansiBaseline)('stripANSI treats $name as Bun does, also through sanitizeText', ({ input, stripped, sanitized }) => {
  expect(bun.stripANSI(input)).toBe(stripped)
  expect(sanitizeText(input)).toBe(sanitized)
})

it.each([
  [[1_000, 2_000], 1_000, 2_000],
  [[0, 16], 0, 16],
  [[-8], 4_088, 4_096],
  [[5_000], 4_096, 4_096],
])('file().slice(%j) is a window with Blob semantics', async (range, start, end) => {
  const content = Buffer.from(Array.from({ length: 4_096 }, (_, i) => i % 251))
  const slice = bun.file(path.join(tempDir({ 'f.bin': content }), 'f.bin')).slice(...range)
  expect(slice.size).toBe(end - start)
  expect(Buffer.from(await slice.bytes()).equals(content.subarray(start, end))).toBe(true)
})

it.each([[undefined, true], [true, true], [false, false]])('spawn with windowsHide %s passes %s: a GUI host must not flash a console', (windowsHide, expected) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() })
  const spawn = vi.fn(() => child)
  bunSpawn(['node', '--version'], { cwd: 'dir', env: { A: '1' }, windowsHide }, spawn as never)
  expect(spawn).toHaveBeenCalledWith('node', ['--version'], expect.objectContaining({ cwd: 'dir', env: { A: '1' }, windowsHide: expected }))
})

describe('which', () => {
  const suffix = process.platform === 'win32' ? '.CMD' : ''
  const original = { ...process.env }
  afterEach(() => { Object.assign(process.env, { PATH: original.PATH, PATHEXT: original.PATHEXT ?? '' }) })

  it('follows the current PATH, an explicit PATH, and cwd for a relative command; a miss is null', () => {
    const [first, second] = [tempDir(), tempDir()]
    for (const dir of [first, second]) fs.writeFileSync(path.join(dir, `tool${suffix}`), '', { mode: 0o755 })
    process.env.PATHEXT = '.CMD;.EXE'

    // Cached lookups are keyed by command and PATH, which relies on Bun.hash honouring its seed.
    process.env.PATH = first
    expect($which('tool')).toBe(path.join(first, `tool${suffix}`))
    expect($which('missing-tool')).toBeNull()
    process.env.PATH = second
    expect($which('tool')).toBe(path.join(second, `tool${suffix}`))

    const fresh = { cache: WhichCachePolicy.Bypass }
    expect($which('tool', { ...fresh, PATH: first })).toBe(path.join(first, `tool${suffix}`))
    expect($which(`./tool${suffix}`, { ...fresh, cwd: first })).toBe(path.join(first, `tool${suffix}`))
    expect($which(`./tool${suffix}`, fresh)).toBeNull()
  })
})
