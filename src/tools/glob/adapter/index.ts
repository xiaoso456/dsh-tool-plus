/**
 * DSH glob tool — adapter that wires the verbatim OMP glob engine
 * (`src/tools/omp/tools/glob.ts`) into DSH's `defineTool` contract.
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
import type { RuntimeConfig } from '../../../config/settings.ts'
import { detailsOf, noticeOf, textOf } from '../../bridge/result.ts'
import { createOmpSession } from '../../bridge/session.ts'
import { renderOmpPrompt } from '../../shared/omp-prompt.ts'
import { GlobTool, globSearchPath } from '../../omp/tools/glob.ts'
import { searchPathsCardMeta } from '../../../web/host/search.ts'
import globMd from './prompts/tools/glob.md' with { type: 'text' }
import type { AgentToolResult } from '../../omp/tools/tool-types.ts'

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
  const text = textOf(result, 'glob')
  const details = detailsOf(result)
  return {
    path: String(details.scopePath ?? globSearchPath(args) ?? ''),
    text: text + noticeOf(result),
    ...(typeof details.fileCount === 'number' ? { fileCount: details.fileCount } : {}),
    ...(typeof details.truncated === 'boolean' ? { truncated: details.truncated } : {}),
    ...(Array.isArray(details.files) ? { paths: details.files.filter((entry): entry is string => typeof entry === 'string') } : {}),
  }
}

/** 完整执行链路（defineTool.execute 与单测共用）。 */
export async function executeGlobTool(exec: any, cfg: RuntimeConfig, args: any): Promise<GlobToolOutput> {
  const session = createOmpSession(exec, cfg)
  const tool = new GlobTool(session)
  const result = await tool.execute({
    // Everything the model sent: the engine refuses what it does not know.
    ...args,
    // 未显式传参时使用配置默认值（globHiddenDefault/globGitignoreDefault，
    // 默认 true = 现状硬编码行为）
    hidden: typeof args.hidden === 'boolean' ? args.hidden : cfg.globHiddenDefault,
    gitignore: typeof args.gitignore === 'boolean' ? args.gitignore : cfg.globGitignoreDefault,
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
    description: renderOmpPrompt(globMd, {
      // OMP's internal URLs do not exist in DSH.
      adapt: [['paths or internal URLs (`local://*.md`, `omp://**/*.md`);', 'paths;']],
    }),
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
      return executeGlobTool(exec, getConfig(), args)
    },
    // 只读，和官方的搜索工具一样可以并行；不声明的话宿主会让同一批调用排队。
    isConcurrencySafe: () => true,
    presentCall: (args: any) => {
      const target = globSearchPath(args) ?? '*'
      return { card: 'generic', title: `Glob ${target.slice(0, 80)}`, kind: 'execute', rawInput: target }
    },
  }))
}
