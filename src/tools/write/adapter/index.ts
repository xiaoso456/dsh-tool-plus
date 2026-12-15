/**
 * DSH write tool — adapter that wires the verbatim OMP write engine
 * (`src/tools/write/adapter/omp/`) into DSH's `defineTool` contract.
 *
 * This file is pure glue. All write logic lives in `omp/` (copied verbatim);
 * this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - constructs the verbatim `WriteTool` and calls its `execute`,
 *  - converts the `AgentToolResult` back to a DSH tool result.
 *
 * LSP/ACP/TUI are absent in DSH (plan.md §2): the writethrough is injected
 * from the shared write channel (DSH ctx.fs by default, OMP native on demand),
 * diagnostics are never produced, and no TUI rendering happens.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AgentToolResult } from '@oh-my-pi/pi-agent-core'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { renderOmpPrompt, sanitizeWritePrompt } from '../../shared/omp-prompt.ts'
import { attachOmpSessionState, persistOmpSessionState } from '../../shared/session-state.ts'
// Web 卡片投影（plan web-tool-cards §4.1）：纯计算、无 I/O，meta 只带 path + lang。
import { projectWriteCardMeta } from '../../../web/host/write.ts'
import { Settings } from '../../omp/config/settings.ts'
import { getDefault } from '../../omp/config/settings-schema.ts'
import type { ToolSession } from '../../omp/sdk.ts'
import type { WritethroughCallback } from '../../omp/tools/writethrough.ts'
import { writethroughNoop } from '../../omp/tools/writethrough.ts'
import { WriteTool } from '../../omp/tools/write.ts'
import { createWriteChannel } from '../../omp/tools/write-channel.ts'
import writeMd from '../../omp/prompts/tools/write.md' with { type: 'text' }

// OMP tools import `Settings` from the tools barrel (`..`); surface it here.
export type { Settings } from '../../omp/config/settings.ts'
export type { ToolSession } from '../../omp/sdk.ts'

/** Build the OMP ToolSession facade over a DSH exec context. */
function createToolSession(exec: any, cfg: RuntimeConfig): ToolSession {
  const cwd: string = exec?.agent?.session?.header?.cwd ?? process.cwd()
  const settings = new Settings(cfg, getDefault)
  const session: ToolSession = { cwd, settings, hasEditTool: true }
  // 恢复本 DSH session 上次调用保存的 OMP 引擎状态（冲突注册表等，T11-2）。
  attachOmpSessionState(session, exec?.agent?.session)
  return session
}

/** Extract the text content of an OMP AgentToolResult (throws on isError). */
function toText(result: AgentToolResult<any>): string {
  const text = result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  if (result.isError) {
    throw new Error(text || 'write failed')
  }
  return text
}

/** DSH write 工具输出形状（output.schema 镜像）。 */
export interface WriteToolOutput {
  path: string
  text: string
  /** 卡片用语法提示；认不出语言时不带该键（meta 里不许出现 undefined）。 */
  lang?: string
}

/** 完整执行链路（defineTool.execute 与单测共用）。 */
export async function executeWriteTool(exec: any, cfg: RuntimeConfig, args: any, ctx?: Context | null): Promise<WriteToolOutput> {
  const session = createToolSession(exec, cfg)
  // ctx 在场时按 writeBackend 选通道；直调/单测无 ctx 时退回 OMP 原生直写。
  const writethrough: WritethroughCallback = ctx ? createWriteChannel(ctx, exec, cfg) : writethroughNoop
  const tool = new WriteTool(session, writethrough)
  try {
    const result = await tool.execute(
      'write',
      { path: String(args.path ?? ''), content: String(args.content ?? '') },
      exec.signal,
    )
    const text = toText(result)
    const details = (result.details ?? {}) as Record<string, unknown>
    // 卡片投影只读 resolvedPath/args.path 与扩展名表：不读 before、不算 diff。
    const card = projectWriteCardMeta({ resolvedPath: details.resolvedPath }, args)
    return {
      path: String(details.resolvedPath ?? args.path ?? ''),
      text,
      ...(card !== null && card.lang !== undefined ? { lang: card.lang } : {}),
    }
  } finally {
    // 引擎可能惰性新建了 ConflictHistory / EditStore 等状态，写回共享
    // 存储供下次调用恢复（T11-2 / A-4：快照库随会话跨调用保持，write.ts 会
    // 对其 invalidate）。
    persistOmpSessionState(exec?.agent?.session, session)
  }
}

/**
 * Register the write tool (OMP native `path` + `content` parameters).
 */
export function registerWrite(ctx: Context, getConfig: () => RuntimeConfig): void {
  ctx.tools.register(defineTool({
    name: 'write',
    // OMP 原版提示词（prompts/tools/write.md verbatim，无 DSH 不适用提法）。
    description: renderOmpPrompt(sanitizeWritePrompt(writeMd), {}),
    parameters: {
      path: { type: 'string', required: true, description: 'File path to write, or archive/sqlite target, or hashline header.' },
      content: { type: 'string', required: true, description: 'Full file content.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          text: { type: 'string', required: true },
          lang: { type: 'string' },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      // 契约形状 { kind:'write', path, lang?, madeExecutable? }；无可用路径 → null
      // （presentationMeta 返回 undefined 会被宿主判成 non-lossless JSON，把成功的
      //  调用改写成 isError，所以"不产卡"必须显式返回 null）。
      presentationMeta: (_args: any, value: any) => (projectWriteCardMeta(value) ?? null) as any,
    },
    async execute(args: any, exec: any) {
      return executeWriteTool(exec, getConfig(), args, ctx)
    },
    presentCall: (args: any) => ({
      card: 'generic',
      title: `Write ${String(args.path).slice(0, 80)}`,
      kind: 'execute',
      rawInput: String(args.path),
    }),
    presentResult: (_args: any, result: any) => {
      if ((result as any)?.isError) return undefined
      return undefined
    },
  }))
}

// Aliases for integration
export const applyWrite = registerWrite
export const registerWriteTool = registerWrite
export default registerWrite
