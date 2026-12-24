/**
 * 按文件排队：同一个文件的改动一个接一个，不同文件互不等待。
 *
 * DSH 只保证同一条消息里的 `edit`、`write` 依次执行；别的会话和子代理各有各的顺序，
 * 而它们都在这个进程里，所以队列放在模块级，全进程一份。管不到的：`bash` 命令、
 * 编辑器和其他进程。做法同 Pi 的 `file-mutation-queue.ts`，另外能占住整个目录（`ast_edit` 用）。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { untilAborted } from '@oh-my-pi/pi-utils'

interface Hold {
  keys: readonly string[]
  released: Promise<void>
}

/** 正占着或还在等的，按到达先后。 */
const holds = new Set<Hold>()

/**
 * 等到 `paths` 都空出来再运行 `run`，结束后让给下一个；等待期间 `signal` 中止则放弃。
 * 占住一个目录就占住了它下面的所有文件。
 *
 * 只等比自己先到、又有重叠的，登记和查看之间没有 `await`，所以不会有两方互相等；
 * 中途放弃的也不影响后来的：前面还没写完的，后来的自己会等。
 */
export async function holdFiles<T>(paths: readonly string[], run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const keys = paths.map(queueKey)
  const ahead = [...holds].filter(hold => hold.keys.some(held => keys.some(key => overlaps(held, key))))
  const { promise: released, resolve: release } = Promise.withResolvers<void>()
  const hold: Hold = { keys, released }
  holds.add(hold)

  try {
    await untilAborted(signal, Promise.all(ahead.map(other => other.released)))
    return await run()
  } finally {
    holds.delete(hold)
    release()
  }
}

/** 同一个文件，或一个在另一个目录之下。 */
function overlaps(a: string, b: string): boolean {
  return a === b || isInside(a, b) || isInside(b, a)
}

function isInside(file: string, directory: string): boolean {
  return file.startsWith(directory.endsWith(path.sep) ? directory : directory + path.sep)
}

/** 同一个文件的不同写法（符号链接、短文件名、Windows 大小写）归到一个键；文件可以还不存在。 */
function queueKey(file: string): string {
  const real = realPathOf(path.resolve(file))
  return process.platform === 'win32' ? real.toLowerCase() : real
}

/** 解析到最近一层存在的目录为止，其余部分原样接上。 */
function realPathOf(absolute: string): string {
  for (let current = absolute; ; current = path.dirname(current)) {
    try {
      return path.join(fs.realpathSync.native(current), path.relative(current, absolute))
    } catch {
      if (path.dirname(current) === current) return absolute
    }
  }
}
