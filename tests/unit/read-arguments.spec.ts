/** Line ranges passed the way other harnesses name them: folded into the path selector, or refused. */
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { foldRangeArguments } from '../../src/tools/omp/tools/read-arguments.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

describe('range arguments from other harnesses', () => {
  const dir = tempDir({ 'a.ts': 'x', 'b.ts': 'x' })

  it.each([
    [{ offset: 20, limit: 5 }, 'a.ts:20-24'],
    [{ offset: 0, limit: 5 }, 'a.ts:1-5'],
    [{ offset: '20' }, 'a.ts:20-'],
    [{ offset: -5 }, 'a.ts:-5'],
    [{ limit: 5 }, 'a.ts:1-5'],
    [{ start_line: 3, end_line: 9 }, 'a.ts:3-9'],
    [{ startLine: 3, limit: 2 }, 'a.ts:3-4'],
    [{ view_range: [3, -1] }, 'a.ts:3-'],
    [{ lines: '3 - 9' }, 'a.ts:3-9'],
    [{ raw: true }, 'a.ts:raw'],
    [{ raw: 'true', offset: 2, limit: 1 }, 'a.ts:raw:2-2'],
    [{ raw: false }, 'a.ts'],
    [{ unrelated: 1 }, 'a.ts'],
    [{ offset: 3, limit: 2, start_line: 3, end_line: 4 }, 'a.ts:3-4'],
    [{ path: 'a.ts:raw', offset: 3 }, 'a.ts:raw:3-'],
    [{ path: 'a.ts:3-4', offset: 3, limit: 2 }, 'a.ts:3-4'],
    [{ path: 'https://example.com/x', limit: 5 }, 'https://example.com/x:1-5'],
  ])('%j reads %s', async (args, target) => {
    expect(await foldRangeArguments({ path: 'a.ts', ...args }, dir)).toBe(target)
  })

  it.each([
    ['malformed', { limit: 'all' }],
    ['reversed', { start_line: 9, end_line: 3 }],
    ['disagreeing with each other', { offset: 1, limit: 2, start_line: 5, end_line: 6 }],
    ['disagreeing with the path', { path: 'a.ts:1-2', offset: 9 }],
    ['meant for one of several paths', { path: 'a.ts;b.ts', offset: 9 }],
    ['next to a selector that takes no lines', { path: 'a.ts:conflicts', offset: 9 }],
  ])('refuses arguments %s, naming the inline form', async (_name, args) => {
    await expect(foldRangeArguments({ path: 'a.ts', ...args }, dir)).rejects.toThrow(/Put the lines in `path` instead/)
  })
})

it('a foreign range reaches the file', async () => {
  const dir = tempDir({ 'a.txt': Array.from({ length: 50 }, (_, i) => `line${i + 1}`).join('\n') })
  const args = { path: 'a.txt', offset: 20, limit: 2, raw: true }
  expect((await executeReadTool(execFor(dir), resolveConfig({}), args, undefined as never)).text).toBe('line20\nline21\n')
})
