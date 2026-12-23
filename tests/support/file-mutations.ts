/**
 * `FileMutations` 端口的测试替身：真写磁盘，同时记录每一次变更；可按目标拒绝。
 * @module tests/support
 */
import { nativeBackend } from '../../src/tools/bridge/file-mutations.ts'
import type { FileMutations } from '../../src/tools/omp/tools/file-mutations.ts'

export interface MutationCall {
  op: 'write' | 'remove'
  path: string
  content?: string | Uint8Array
  signal?: AbortSignal
}

export interface RecordedMutations {
  mutations: FileMutations
  /** 已落地的变更，按发生顺序。 */
  calls: MutationCall[]
}

/** `refuse` 返回错误信息即拒绝该目标的写入（对应宿主拒写）。 */
export function recordMutations(refuse?: (path: string) => string | undefined): RecordedMutations {
  const calls: MutationCall[] = []
  const land = async (call: MutationCall, run: () => Promise<void>): Promise<void> => {
    const reason = refuse?.(call.path)
    if (reason !== undefined) throw new Error(reason)
    await run()
    calls.push(call)
  }
  return {
    calls,
    mutations: {
      writeText: (path, content, signal) => land({ op: 'write', path, content, signal }, () => nativeBackend.writeText(path, content, signal)),
      writeBytes: (path, content, signal) => land({ op: 'write', path, content, signal }, () => nativeBackend.writeBytes(path, content, signal)),
      remove: (path, signal) => land({ op: 'remove', path, signal }, () => nativeBackend.remove(path, signal)),
      admitInPlace: async () => {},
    },
  }
}
