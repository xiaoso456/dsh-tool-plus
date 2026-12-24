/**
 * 按文件排队：同一个文件的改动一个接一个，不同文件互不等待。
 *
 * DSH 只保证同一条消息里的 `edit`、`write` 依次执行；别的会话和子代理各有各的顺序，
 * 而它们都在这个进程里，所以队列放在模块级，全进程一份。管不到的：`bash` 命令、
 * 编辑器和其他进程。做法同 Pi 的 `file-mutation-queue.ts`。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { untilAborted } from '@oh-my-pi/pi-utils'

/** 每个文件的队尾；没人占用也没人等的文件不在表里。 */
const queueTails = new Map<string, Promise<void>>()

/**
 * 等到 `paths` 都空出来再运行 `run`，结束后让给下一个；等待期间 `signal` 中止则放弃。
 *
 * 一次把所有文件的队都排上，中间没有 `await`：先到先得，也不会有两方各占一个互相等。
 */
export async function holdFiles<T>(paths: readonly string[], run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const keys = [...new Set(paths.map(queueKey))]
  const ahead = Promise.all(keys.map(key => queueTails.get(key)))
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>()
  // 放弃等待的也要等前面的结束才算离队，否则后来的会越过仍在写的那一个。
  const tail = ahead.then(() => finished)
  for (const key of keys) queueTails.set(key, tail)
  void tail.then(() => {
    for (const key of keys) if (queueTails.get(key) === tail) queueTails.delete(key)
  })

  try {
    await untilAborted(signal, ahead)
    return await run()
  } finally {
    finish()
  }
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
