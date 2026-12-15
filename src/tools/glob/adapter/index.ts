/**
 * DSH glob tool — adapter that wires the verbatim OMP glob engine
 * (`src/tools/glob/adapter/omp/glob.ts`) into DSH's `defineTool` contract.
 *
 * This file is pure glue. All glob logic lives in `omp/` (copied verbatim);
 * this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - constructs the verbatim `GlobTool` and calls its `execute`,
 *  - converts the `AgentToolResult` back to a DSH tool result, appending the
 *    OMP session-layer meta notice (`formatOutputNotice`, A-6) to the
 *    model-visible text.
 *
 * plan.md 拍板：glob keeps OMP's native single-param style (`path` with a
 * semicolon-delimited multi-target list). DSH `hidden`/`gitignore`/`limit`
 * are surfaced verbatim as optional parameters.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AgentToolResult } from '@oh-my-pi/pi-agent-core'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { renderOmpPrompt, sanitizeGlobPrompt } from '../../shared/omp-prompt.ts'
import { Settings } from '../../omp/config/settings.ts'
import { getDefault } from '../../omp/config/settings-schema.ts'
import type { ToolSession } from '../../omp/sdk.ts'
import { formatOutputNotice, type OutputMeta } from '../../omp/tools/output-meta.ts'
import { GlobTool } from '../../omp/tools/glob.ts'
import { searchPathsCardMeta } from '../../../web/host/search.ts'
import globMd from './prompts/tools/glob.md' with { type: 'text' }

// OMP tools import `Settings` from the tools barrel (`..`); surface it here.
export type { Settings } from '../../omp/config/settings.ts'
export type { ToolSession } from '../../omp/sdk.ts'

/** Build the OMP ToolSession facade over a DSH exec context. */
function createToolSession(exec: any, cfg: RuntimeConfig): ToolSession {
  const cwd: string = exec?.agent?.session?.header?.cwd ?? process.cwd()
  const settings = new Settings(cfg, getDefault)
  return { cwd, settings, hasEditTool: true }
}

/** Extract the text content of an OMP AgentToolResult (throws on isError). */
function toText(result: AgentToolResult<any>): string {
  const text = result.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('\n')
  if (result.isError) {
    throw new Error(text || 'glob failed')
  }
  return text
}

/** DSH glob 工具输出形状（output.schema 镜像）。 */
export interface GlobToolOutput {
  path: string
  text: string
  fileCount?: number
  truncated?: boolean
  /** 引擎的结果路径列表（display 相对路径），卡片按它出 paths 卡。 */
  paths?: string[]
}

/**
 * 把 OMP AgentToolResult 转成 DSH glob 工具输出。
 *
 * 上游 session 层会把 `formatOutputNotice(details.meta)` 的限量/截断提示追加
 * 进模型可见文本（wrapToolWithMetaNotice → appendOutputNotice，refs
 * tools/output-meta.ts:586）；DSH 无 session 层，适配层在此补上（A-6），
 * 否则 glob 超限截断对模型静默。
 */
export function toGlobToolResult(result: AgentToolResult<any>, args: any): GlobToolOutput {
  const text = toText(result)
  const details = (result.details ?? {}) as Record<string, unknown>
  const notice = formatOutputNotice(details.meta as OutputMeta | undefined)
  return {
    path: String(details.scopePath ?? args.path ?? ''),
    text: text + notice,
    ...(typeof details.fileCount === 'number' ? { fileCount: details.fileCount } : {}),
    ...(typeof details.truncated === 'boolean' ? { truncated: details.truncated } : {}),
    ...(Array.isArray(details.files) ? { paths: details.files.filter((entry): entry is string => typeof entry === 'string') } : {}),
  }
}

/**
 * 完整执行链路（defineTool.execute 与单测共用）。
 *
 * `ctx` 参数与 read 的 executeReadTool 对齐（glob 引擎不需要 image bridge /
 * session state，仅占位保持签名一致）。
 */
export async function executeGlobTool(exec: any, cfg: RuntimeConfig, args: any, ctx: Context): Promise<GlobToolOutput> {
  const session = createToolSession(exec, cfg)
  const tool = new GlobTool(session)
  const result = await tool.execute('glob', {
    path: args.path !== undefined ? String(args.path) : undefined,
    // 未显式传参时使用配置默认值（globHiddenDefault/globGitignoreDefault，
    // 默认 true = 现状硬编码行为）
    hidden: typeof args.hidden === 'boolean' ? args.hidden : cfg.globHiddenDefault,
    gitignore: typeof args.gitignore === 'boolean' ? args.gitignore : cfg.globGitignoreDefault,
    limit: args.limit,
  }, exec.signal)
  return toGlobToolResult(result, args)
}

/**
 * Register the glob tool (OMP native `path` + optional `hidden`/`gitignore`/
 * `limit` parameters).
 */
export function registerGlob(ctx: Context, getConfig: () => RuntimeConfig): void {
  ctx.tools.register(defineTool({
    name: 'glob',
    // OMP 原版提示词（prompts/tools/glob.md verbatim），剔除 memory:///scout 提法。
    description: renderOmpPrompt(sanitizeGlobPrompt(globMd), {}),
    parameters: {
      path: { type: 'string', description: 'Glob, file, or directory to search — a single path or a semicolon-delimited list ("src/**/*.ts; test/**/*.ts").' },
      hidden: { type: 'boolean', description: 'Include hidden files (default true).' },
      gitignore: { type: 'boolean', description: 'Respect gitignore (default true). Set false for ignored files such as .env*.', },
      // 具体数字不写死：默认值与上限都是可配的（设置页「搜索结果条数」两个键），
      // 写在描述里会随配置变成假话。被夹取时输出里会明说夹到了多少。
      limit: { type: 'number', description: 'Max results (uses the configured default; a larger value is clamped to the configured cap and the output says so).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string', required: true },
          text: { type: 'string', required: true },
          fileCount: { type: 'number' },
          truncated: { type: 'boolean' },
          // 卡片取数载体（§4.7）：引擎的结果路径列表。
          paths: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      // 卡片 meta：官方 search 卡的 paths 形状（§4.7）。引擎明确报零（paths=[] 且
      // fileCount=0）时投影成空卡；没有零计数背书的裸空数组是脏输入，不产 meta
      // （null，不是 undefined——undefined 会被宿主判成 non-lossless JSON 并改写成 isError）。
      presentationMeta: (_args: any, value: any) => (searchPathsCardMeta(value) as any) ?? null,
    },
    async execute(args: any, exec: any) {
      return executeGlobTool(exec, getConfig(), args, ctx)
    },
    presentCall: (args: any) => ({
      card: 'generic',
      title: `Glob ${String(args.path ?? '*').slice(0, 80)}`,
      kind: 'execute',
      rawInput: String(args.path ?? '*'),
    }),
    presentResult: (_args: any, result: any) => {
      if ((result as any)?.isError) return undefined
      return undefined
    },
  }))
}

// Aliases for integration
export const applyGlob = registerGlob
export const registerGlobTool = registerGlob
export default registerGlob
