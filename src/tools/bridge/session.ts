/**
 * DSH 执行上下文 → OMP `ToolSession` 的唯一构造处。
 *
 * OMP 引擎每次调用拿一个 `ToolSession`；其中只有对话级状态（冲突注册表、hashline
 * 快照、CUT/PUT 寄存器、no-op 守卫）要跨调用存活。状态按 DSH session 对象保存一份
 * `ToolConversationState`，按引用交给每个 `ToolSession`——没有"拷入/写回"，并行调用
 * 天然看到同一份。WeakMap 键控，DSH session 被回收时状态随之释放。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import type { RuntimeConfig } from '../../config/settings.ts'
import type { ToolSession } from '../omp/sdk.ts'
import { ToolConversationState } from '../omp/tools/tool-state.ts'
import { engineSettings } from './settings.ts'

/** 桥接层用到的 DSH 执行上下文子集（宿主的完整类型结构上可赋值）。 */
export interface DshExec {
  agent?: {
    session?: { id?: string; header?: { cwd?: string } }
  }
}

/** 个别工具才需要的会话能力，由该工具的适配器提供。 */
export type OmpSessionCapabilities = Pick<ToolSession, 'imageBridge' | 'getArtifactsDir'>

const states = new WeakMap<object, ToolConversationState>()

/** 会话的对话级状态，首次使用时建立；没有会话时每次都是新的一份。 */
export function conversationStateOf(dshSession: object | undefined): ToolConversationState {
  if (dshSession === undefined) return new ToolConversationState()
  let state = states.get(dshSession)
  if (state === undefined) {
    state = new ToolConversationState()
    states.set(dshSession, state)
  }
  return state
}

/** 会话工作目录；无会话上下文时退回进程目录。 */
export function sessionCwd(exec: DshExec | undefined): string {
  return exec?.agent?.session?.header?.cwd ?? process.cwd()
}

/** 为一次工具调用建 OMP 会话。 */
export function createOmpSession(
  exec: DshExec | undefined,
  cfg: RuntimeConfig,
  capabilities: OmpSessionCapabilities = {},
): ToolSession {
  return {
    cwd: sessionCwd(exec),
    settings: engineSettings(cfg),
    hasEditTool: true,
    state: conversationStateOf(exec?.agent?.session),
    ...capabilities,
  }
}
