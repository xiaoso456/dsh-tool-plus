/**
 * Measures how long this machine takes to open a small file: the settings
 * page's "文件打开延迟" check. Searching a large folder is mostly opening
 * files, and antivirus software that inspects each one can make that a hundred
 * times slower without leaving a trace anywhere.
 *
 * It opens files it is still writing. Files that were there before would not
 * do: a scanner remembers what it has seen, so a folder searched a minute ago
 * looks fast, and one nobody has read yet mixes in the time the disk takes.
 * Nor would new files that are already closed: Defender lets those through
 * without a scan (0.02 ms). While the writer still holds them, the first open
 * waits for one (3 ms), as it does for an old file Defender has not seen.
 * @module @xiaoso/dsh-tool-plus/host/file-open-probe
 */

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { FileOpenSpeedValue } from '../rpc/runtime-status.ts'

const FILE_COUNT = 40

/**
 * How many times longer a file takes than the null device, with nothing in the
 * way. The null device is no file, so nothing that watches files sees it, but a
 * slow or busy computer holds it up just as much. Measured 4.6 to 5.5, idle and
 * under full load alike, while the plain times doubled.
 */
const NORMAL_RATIO = 5

/**
 * From this many times normal on, something other than the file system takes the
 * time. Huorong made every open 4 to 8 times normal (0.085 to 0.17 ms against
 * 0.02), Defender the first one more than 100 times.
 */
const SLOW_FACTOR = 2

/** The times of one round, in ms: each file, and the null device right after it. */
export interface OpenTimes {
  files: number[]
  bare: number[]
}

/**
 * What one open costs: the slowest of the fastest tenth. Whatever inspects
 * files holds up every one of them, while a busy computer holds up only some.
 */
function openCost(times: readonly number[]): number {
  return [...times].sort((a, b) => a - b)[Math.floor((times.length - 1) / 10)]!
}

/** What the first and the second round say about who is in the way. */
export function judgeFileOpen(first: OpenTimes, again: OpenTimes): FileOpenSpeedValue {
  const firstMs = openCost(first.files)
  const againMs = openCost(again.files)
  const normalMs = openCost([...first.bare, ...again.bare]) * NORMAL_RATIO
  const limit = normalMs * SLOW_FACTOR
  return { slow: againMs >= limit ? 'every-open' : firstMs >= limit ? 'first-open' : 'none', firstMs, againMs, normalMs }
}

/** Synchronous calls, because the thread pool would add more than there is to measure. */
function timeOpen(file: string): number {
  const start = performance.now()
  fs.closeSync(fs.openSync(file, 'r'))
  return performance.now() - start
}

/** Open and close every file once; the host gets a turn after each. */
async function openEach(files: readonly string[]): Promise<OpenTimes> {
  const times: OpenTimes = { files: [], bare: [] }
  for (const file of files) {
    times.files.push(timeOpen(file))
    times.bare.push(timeOpen(os.devNull))
    await nextTurn()
  }
  return times
}

export async function probeFileOpen(): Promise<FileOpenSpeedValue> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tool-plus-open-probe-'))
  const writers: fs.promises.FileHandle[] = []
  try {
    const files: string[] = []
    for (let i = 0; i < FILE_COUNT; i++) {
      const file = path.join(dir, `${i}.c`)
      // Unlike any other file, so that no scanner knows it already.
      const writer = await fs.promises.open(file, 'wx')
      writers.push(writer)
      await writer.writeFile(`/* ${randomUUID()} */\nint main(void) { return ${i}; }\n`)
      files.push(file)
    }
    const first = await openEach(files)
    return judgeFileOpen(first, await openEach(files))
  } finally {
    await Promise.all(writers.map(writer => writer.close()))
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
