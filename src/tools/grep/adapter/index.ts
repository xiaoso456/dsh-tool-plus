/**
 * DSH grep tool — adapter that wires the verbatim OMP grep engine
 * (`src/tools/omp/tools/grep.ts`) into DSH's `defineTool` contract.
 *
 * This file is pure glue. All grep logic lives in `omp/` (copied verbatim);
 * this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - constructs the verbatim `GrepTool` and calls its `execute`,
 *  - converts the `AgentToolResult` back to a DSH tool result, appending the
 *    OMP session-layer meta notice (`formatOutputNotice`, A-6) to the
 *    model-visible text.
 *
 * Parameters follow OMP's native style (`pattern` regex + `path` with inline
 * `:N-M` selectors); the DSH tool exposes the same schema so nothing is lost.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { detailsOf, noticeOf, textOf } from '../../bridge/result.ts'
import { createOmpSession } from '../../bridge/session.ts'
import { ensureArtifactsDir } from '../../shared/artifacts.ts'
import { renderOmpPrompt } from '../../shared/omp-prompt.ts'
import { GrepTool } from '../../omp/tools/grep.ts'
import { searchMatchesCardMeta } from '../../../web/host/search.ts'
import grepMd from './prompts/tools/grep.md' with { type: 'text' }
import type { AgentToolResult } from '../../omp/tools/tool-types.ts'

/** DSH grep 工具输出形状（output.schema 镜像）。 */
export interface GrepToolOutput {
  text: string
  matchCount?: number
  fileCount?: number
  files?: string[]
  scopePath?: string
  truncated?: boolean
  /** 引擎给渲染器的分组显示文本（`# dir/` + `## file` + `*N│line` 代码帧）。 */
  displayContent?: string
  /** 搜索时的会话 cwd：display 头里的相对路径按它还原成绝对路径。 */
  cwd?: string
}

/**
 * 把 OMP AgentToolResult 转成 DSH grep 工具输出。
 *
 * 上游 session 层会把 `formatOutputNotice(details.meta)` 的限量/截断提示追加
 * 进模型可见文本（wrapToolWithMetaNotice → appendOutputNotice，refs
 * tools/output-meta.ts:586）；DSH 无 session 层，适配层在此补上（A-6），
 * 否则 grep 的列宽截断/限量对模型静默。
 */
export function toGrepToolResult(result: AgentToolResult<any>): GrepToolOutput {
  const text = textOf(result, 'grep')
  const details = detailsOf(result)
  return {
    text: text + noticeOf(result),
    ...(typeof details.matchCount === 'number' ? { matchCount: details.matchCount } : {}),
    ...(typeof details.fileCount === 'number' ? { fileCount: details.fileCount } : {}),
    ...(Array.isArray(details.files) ? { files: details.files as string[] } : {}),
    ...(typeof details.scopePath === 'string' ? { scopePath: details.scopePath } : {}),
    ...(details.truncated === true ? { truncated: true } : {}),
    ...(typeof details.displayContent === 'string' ? { displayContent: details.displayContent } : {}),
    ...(typeof details.cwd === 'string' ? { cwd: details.cwd } : {}),
  }
}

/** 完整执行链路（defineTool.execute 与单测共用）。 */
export async function executeGrepTool(exec: any, cfg: RuntimeConfig, args: any): Promise<GrepToolOutput> {
  // URL 目标要先把抓取结果落成文件再搜（引擎的 materializeUrlTarget）；按会话 id
  // 分目录，互不共享。目录拿不到时引擎报「cannot materialize read artifacts」。
  const session = createOmpSession(exec, cfg, {
    getArtifactsDir: () => ensureArtifactsDir(exec?.agent?.session?.id ?? 'anonymous'),
  })
  const tool = new GrepTool(session)
  const params: Record<string, unknown> = { pattern: String(args.pattern ?? '') }
  if (args.path !== undefined && args.path !== null && args.path !== '') {
    params.path = String(args.path)
  }
  if (typeof args.case === 'boolean') {
    params.case = args.case
  } else {
    // 未显式传参时使用配置默认值（grepCaseDefault，默认 true = 现状硬编码行为）
    params.case = cfg.grepCaseDefault
  }
  if (typeof args.gitignore === 'boolean') {
    params.gitignore = args.gitignore
  } else {
    // 同上：grepGitignoreDefault（默认 true = 现状硬编码行为）
    params.gitignore = cfg.grepGitignoreDefault
  }
  if (typeof args.skip === 'number') params.skip = args.skip
  const result = await tool.execute(params as never, exec.signal)
  return toGrepToolResult(result)
}

/**
 * Register the grep tool (OMP-native `pattern` + `path` parameters; the `path`
 * accepts an inline `:N-M` selector and may be a semicolon-delimited list).
 */
export function registerGrep(ctx: Context, getConfig: () => RuntimeConfig): void {
  ctx.tools.register(defineTool({
    name: 'grep',
    // OMP 原版提示词（prompts/tools/grep.md verbatim），剔除 internal URL/scout 提法。
    description: renderOmpPrompt(grepMd),
    parameters: {
      pattern: { type: 'string', required: true, description: 'Regex pattern to search for.' },
      path: { type: 'string', description: 'File/directory/glob/URL target with optional inline ":N-M" selector, or a ";"-delimited list; omitted = workspace root (".").' },
      case: { type: 'boolean', description: 'Case-sensitive search (default: true — pass false to ignore case).' },
      gitignore: { type: 'boolean', description: 'Respect .gitignore (default: true).' },
      skip: { type: 'number', description: 'Files to skip before collecting results (paginate past a prior file limit).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          matchCount: { type: 'number' },
          fileCount: { type: 'number' },
          files: { type: 'array', items: { type: 'string' } },
          scopePath: { type: 'string' },
          truncated: { type: 'boolean' },
          // 卡片取数载体（§4.5）：引擎的分组显示文本 + 会话 cwd。
          displayContent: { type: 'string' },
          cwd: { type: 'string' },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      // 卡片 meta：官方 search 卡的 grouped-matches 形状（§4.5）。引擎明确报零
      // （matchCount=0）时投影成空卡；有匹配却解析不出分组、或没有零计数背书
      // 的脏输入，则不产 meta（null，客户端退回通用行，结果文本照样完整可见）。
      // 不能返回 undefined——那会被宿主判成 non-lossless JSON 并改写成 isError。
      presentationMeta: (_args: any, value: any) => (searchMatchesCardMeta(value) as any) ?? null,
    },
    async execute(args: any, exec: any) {
      return executeGrepTool(exec, getConfig(), args)
    },
    // 只读，和官方的搜索工具一样可以并行；不声明的话宿主会让同一批调用排队。
    isConcurrencySafe: () => true,
    presentCall: (args: any) => ({
      card: 'generic',
      title: `Grep ${String(args.pattern ?? '').slice(0, 60)}`,
      kind: 'execute',
      rawInput: String(args.path ?? '.'),
    }),
  }))
}
