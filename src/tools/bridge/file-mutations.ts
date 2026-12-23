/**
 * 用户文件变更的唯一出口：引擎的 `FileMutations` 端口在宿主上的实现。
 *
 * 两个后端（配置 `writeBackend`）：
 *  - dsh（默认）：走 `ctx.fs`——暂存 + fsync + 原子替换、按目标加锁；
 *  - native：直接 `node:fs`，更快，文本写入不原子。
 * 重试在后端之外统一施加，"哪些错误算暂时占用"由后端自己声明（见 write-retry.ts）。
 *
 * 沙箱接入点：{@link MutationPolicy}。每一种变更（含引擎原地改写）动手前都先问它；
 * 缺省不传，即直通宿主。宿主自带的 per-call 策略仍随 `ctx.fs` 调用下传。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import { randomUUID } from 'node:crypto'
import * as nodeFs from 'node:fs/promises'
import * as nodePath from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
// Loads the ctx.fs module augmentation on Context.
import type {} from '@deepseek-ai/dsh-fs'
import type { RuntimeConfig } from '../../config/settings.ts'
import type { FileMutations } from '../omp/tools/file-mutations.ts'
import { resolveSandboxPolicy } from './sandbox-policy.ts'
import { sessionCwd, type DshExec } from './session.ts'
import { isNativeWriteContention, isReplaceFileContention, writeWithRetry } from './write-retry.ts'

/** 一次变更的意图；`in-place` 表示字节由引擎自己写。 */
export interface MutationIntent {
  op: 'write' | 'remove' | 'in-place'
  path: string
}

/** 变更放行策略：拒绝时抛错。 */
export type MutationPolicy = (intent: MutationIntent) => void | Promise<void>

/** 落盘后端：只管怎么写，不管重试与放行。 */
export interface MutationBackend extends Omit<FileMutations, 'admitInPlace'> {
  /** 是否为暂时的文件占用（原文件完好，重试安全）。 */
  isContention(error: unknown): boolean
}

function hostBackend(ctx: Context, exec: DshExec | undefined): MutationBackend {
  const cwd = sessionCwd(exec)
  const resolve = (path: string, signal?: AbortSignal) => ctx.fs.resolve(path, { cwd, signal })
  return {
    isContention: isReplaceFileContention,
    async writeText(path, content, signal) {
      await ctx.fs.writeText(await resolve(path, signal), content, undefined, signal, resolveSandboxPolicy(ctx, exec))
    },
    async writeBytes(path, data, signal) {
      await ctx.fs.writeBytes(await resolve(path, signal), data, undefined, signal, resolveSandboxPolicy(ctx, exec))
    },
    async remove(path, signal) {
      // `ctx.fs.resolve` 会跟随符号链接，deleteFile 删的是链接目标；这里要删的是链接本身。
      const entry = await ctx.fs.lstat(path, { cwd }, signal)
      if (entry?.type === 'symlink') return nodeFs.unlink(path)
      await ctx.fs.deleteFile(await resolve(path, signal), undefined, signal, resolveSandboxPolicy(ctx, exec))
    },
  }
}

/** 直写后端；没有宿主 `ctx.fs` 时（单测、直调）也用它。 */
export const nativeBackend: MutationBackend = {
  isContention: isNativeWriteContention,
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

function retriesOf(cfg: RuntimeConfig): number {
  if (cfg.writeRetryEnabled === false) return 0
  return cfg.writeRetryCount ?? 3
}

/** 在后端之上叠加放行策略与占用重试。 */
export function mutationsOver(backend: MutationBackend, cfg: RuntimeConfig, policy?: MutationPolicy): FileMutations {
  const run = async (intent: MutationIntent, signal: AbortSignal | undefined, mutate: () => Promise<void>): Promise<void> => {
    await policy?.(intent)
    await writeWithRetry(mutate, { retries: retriesOf(cfg), signal, isRetryable: backend.isContention })
  }
  return {
    writeText: (path, content, signal) => run({ op: 'write', path }, signal, () => backend.writeText(path, content, signal)),
    writeBytes: (path, data, signal) => run({ op: 'write', path }, signal, () => backend.writeBytes(path, data, signal)),
    remove: (path, signal) => run({ op: 'remove', path }, signal, () => backend.remove(path, signal)),
    admitInPlace: async (path) => { await policy?.({ op: 'in-place', path }) },
  }
}

/** 为一次工具调用建变更出口。 */
export function createFileMutations(
  ctx: Context | null | undefined,
  exec: DshExec | undefined,
  cfg: RuntimeConfig,
  policy?: MutationPolicy,
): FileMutations {
  const useHost = cfg.writeBackend !== 'native' && ctx?.fs !== undefined
  return mutationsOver(useHost ? hostBackend(ctx, exec) : nativeBackend, cfg, policy)
}
