/**
 * OMP `AgentToolResult` → DSH 工具输出的公共转换。
 *
 * OMP 用 `isError` 结果报错，DSH 用抛异常；OMP 的截断/限量提示由 session 层在工具
 * 之外追加（`formatOutputNotice`），DSH 没有那一层，由各适配器从这里取。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import { formatOutputNotice, type OutputMeta } from '../omp/tools/output-meta.ts'
import type { AgentToolResult } from '../omp/tools/tool-types.ts'

/** 结果的文本内容；`isError` 时抛出，消息即引擎给模型的原文。 */
export function textOf(result: AgentToolResult<any>, toolName: string): string {
  const text = result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  if (result.isError) throw new Error(text || `${toolName} failed`)
  return text
}

/** 引擎结果的 details，缺省为空对象。 */
export function detailsOf(result: AgentToolResult<any>): Record<string, unknown> {
  return (result.details ?? {}) as Record<string, unknown>
}

/** 截断/限量提示文本，没有则为空串。 */
export function noticeOf(result: AgentToolResult<any>): string {
  return formatOutputNotice(detailsOf(result).meta as OutputMeta | undefined)
}
