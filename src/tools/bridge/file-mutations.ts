/**
 * 用户文件变更的唯一出口：引擎的 `FileMutations` 端口的实现。
 *
 * 直接写磁盘，和上游一样，不经过宿主的 `ctx.fs`：宿主的权限模式（仅可查看、工作区内修改）
 * 因此对这里不起作用。文本原地写入，不是原子的；整包字节先写临时文件再改名。
 * 同一个文件的改动排队进行（见 file-queue.ts），被别的进程占用时按设置重试（见 write-retry.ts）。
 *
 * 要限制写入时从 {@link MutationPolicy} 接：每一种变更（含引擎原地改写）动手前都先问它，
 * 缺省不传，即不限制。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import { randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs/promises'
import * as nodePath from 'node:path'
import type { RuntimeConfig } from '../../config/settings.ts'
import type { FileMutations, HeldFiles } from '../omp/tools/file-mutations.ts'
import { holdFiles } from './file-queue.ts'
import { writeWithRetry } from './write-retry.ts'

/** 一次变更的意图；`in-place` 表示字节由引擎自己写。 */
export interface MutationIntent {
  op: 'write' | 'remove' | 'in-place'
  path: string
}

/** 变更放行策略：拒绝时抛错。 */
export type MutationPolicy = (intent: MutationIntent) => void | Promise<void>

/** 只管怎么写，不管排队、重试与放行。 */
export type RawWrites = Omit<HeldFiles, 'admitInPlace'>

export const rawWrites: RawWrites = {
  async writeText(path, content) {
    await withParentDir(path, () => nodeFs.writeFile(path, content, 'utf8'))
  },
  async writeBytes(path, data) {
    // 整包重写中途崩溃不能毁掉原文件：先写同目录临时文件再改名。
    const staged = `${path}.tmp-${randomUUID()}`
    try {
      await withParentDir(path, () => nodeFs.writeFile(staged, data))
      await nodeFs.rename(staged, path)
    } catch (error) {
      await nodeFs.rm(staged, { force: true })
      throw error
    }
  },
  async remove(path) {
    await nodeFs.unlink(path)
  },
}

/** 父目录多半已存在，只在 ENOENT 时补建并重试一次。 */
async function withParentDir(path: string, write: () => Promise<void>): Promise<void> {
  try {
    await write()
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== 'ENOENT') throw error
    await nodeFs.mkdir(nodePath.dirname(path), { recursive: true })
    await write()
  }
}

/** 为一次工具调用建变更出口：排队、放行策略和占用重试叠加在 `raw` 之上。 */
export function createFileMutations(cfg: RuntimeConfig, policy?: MutationPolicy, raw: RawWrites = rawWrites): FileMutations {
  const retries = cfg.writeRetryEnabled ? cfg.writeRetryCount : 0

  const heldFiles = (signal: AbortSignal | undefined): HeldFiles => {
    const land = async (intent: MutationIntent, mutate: () => Promise<void>): Promise<void> => {
      await policy?.(intent)
      await writeWithRetry(mutate, { retries, signal })
    }
    return {
      writeText: (path, content) => land({ op: 'write', path }, () => raw.writeText(path, content)),
      writeBytes: (path, data) => land({ op: 'write', path }, () => raw.writeBytes(path, data)),
      remove: path => land({ op: 'remove', path }, () => raw.remove(path)),
      admitInPlace: async (path) => { await policy?.({ op: 'in-place', path }) },
    }
  }

  return { hold: (paths, run, signal) => holdFiles(paths, () => run(heldFiles(signal)), signal) }
}
