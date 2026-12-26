/**
 * The "文件打开延迟" check: what it measures, how it judges it, and what
 * the page says about it.
 * @module tests
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { actionResult } from '../../src/client/action-result.ts'
import { en, zh } from '../../src/client/locales.ts'
import { TOOL_PLUS_FIELDS } from '../../src/config/fields.ts'
import { judgeFileOpen, type OpenTimes } from '../../src/host/file-open-probe.ts'
import { runtimeStatusEndpoints } from '../../src/host/rpc/runtime-status.ts'
import { FILE_OPEN_SPEED_ENDPOINT, type FileOpenSpeedValue } from '../../src/rpc/runtime-status.ts'

const endpoints = runtimeStatusEndpoints(() => { throw new Error('not needed') }, {} as never)

describe('file open speed', () => {
  const round = (file: number, bare: number): OpenTimes => ({ files: Array<number>(40).fill(file), bare: Array<number>(40).fill(bare) })

  // Figures measured on one machine; the null device takes 0.004 ms on it.
  it.each([
    ['nothing in the way', 0.02, 0.02, 0.004, 'none', [false, false, false]],
    ['a computer three times slower', 0.06, 0.06, 0.012, 'none', [false, false, false]],
    ['Defender', 3.3, 0.02, 0.004, 'first-open', [true, false, false]],
    ['Huorong', 0.13, 0.13, 0.004, 'every-open', [true, true, false]],
    ['Huorong, the fastest it ever was', 0.085, 0.085, 0.004, 'every-open', [true, true, false]],
  ] as const)('%s: %s ms, then %s ms', (_, first, again, bare, slow, wrong) => {
    const value = judgeFileOpen(round(first, bare), round(again, bare))
    expect(value.slow).toBe(slow)
    for (const locale of [zh, en]) {
      const shown = actionResult(key => locale[key], FILE_OPEN_SPEED_ENDPOINT, value)
      expect(shown.tone).toBe(slow === 'none' ? 'ok' : 'warn')
      // Only what is slow stands out, and only then there is something to do.
      expect(shown.figures!.map(figure => figure.wrong)).toEqual(wrong)
      expect(shown.figures![0]!.value).toContain(first.toFixed(2))
      expect((shown.advice?.items.length ?? 0) > 0).toBe(slow !== 'none')
      for (const { share } of shown.figures!) expect(share > 0 && share <= 1).toBe(true)
      expect(JSON.stringify(Object.values(shown))).not.toMatch(/\{\w+\}/)
    }
  })

  it('does not take a busy computer for a scanner', () => {
    // Most opens had to wait for the processor, a few did not.
    const waits = (ms: number): number[] => Array.from({ length: 40 }, (_, i) => i % 5 === 0 ? ms : ms + 0.4)
    const busy = { files: waits(0.04), bare: waits(0.008) }
    expect(judgeFileOpen(busy, busy).slow).toBe('none')
  })

  describe('on the real file system', () => {
    let temp: string
    beforeEach(() => {
      temp = fs.mkdtempSync(path.join(os.tmpdir(), 'open-probe-spec-'))
      for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, temp)
    })
    afterEach(() => {
      vi.unstubAllEnvs()
      fs.rmSync(temp, { recursive: true, force: true })
    })

    it('times real files and leaves none behind', async () => {
      const value = await endpoints[FILE_OPEN_SPEED_ENDPOINT]!({}) as FileOpenSpeedValue
      expect(value.firstMs).toBeGreaterThan(0)
      expect(value.againMs).toBeGreaterThan(0)
      expect(fs.readdirSync(temp)).toEqual([])
    })
  })
})

it('every button of the settings page has an endpoint that answers it', () => {
  const buttons = TOOL_PLUS_FIELDS.filter(field => field.kind === 'action')
  expect(buttons.length).toBeGreaterThan(0)
  for (const { actionKey } of buttons) expect(endpoints).toHaveProperty([actionKey!])
})
