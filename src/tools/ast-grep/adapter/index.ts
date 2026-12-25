/**
 * DSH ast_grep tool — adapter that wires the verbatim OMP AST grep engine
 * (`src/tools/omp/tools/ast-grep.ts`) into DSH's `defineTool`
 * contract.
 *
 * This file is pure glue. All search logic lives in `omp/` (copied verbatim
 * from OMP `tools/ast-grep.ts`); this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - constructs the verbatim `AstGrepTool` and calls its `execute`,
 *  - converts the `AgentToolResult` back to a DSH tool result.
 *
 * ast_grep is a READ-ONLY query: it matches AST patterns and returns hashline
 * headers + line-numbered matches. There is no preview or apply step.
 *
 * Parameter shape is OMP-native (`pat` + optional `path`/`skip`), mirroring
 * `tools/ast-grep.ts` verbatim. No TUI/ACP rendering happens in DSH; the
 * model-facing `result.text` is surfaced directly.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { detailsOf, textOf } from '../../bridge/result.ts'
import { createOmpSession } from '../../bridge/session.ts'
import { renderOmpPrompt } from '../../shared/omp-prompt.ts'
import { AstGrepTool } from '../../omp/tools/ast-grep.ts'
import { searchMatchesCardMeta } from '../../../web/host/search.ts'
import astGrepMd from '../../omp/prompts/tools/ast-grep.md' with { type: 'text' }
import type { AgentToolResult } from '../../omp/tools/tool-types.ts'

/** DSH ast_grep 工具输出形状（output.schema 镜像）。 */
export interface AstGrepToolOutput {
  text: string
  matchCount?: number
  fileCount?: number
  files?: string[]
  scopePath?: string
  truncated?: boolean
  /** 引擎给渲染器的分组显示文本（与 grep 同构）。 */
  displayContent?: string
  /** 搜索时的会话 cwd：display 头里的相对路径按它还原成绝对路径。 */
  cwd?: string
}

/**
 * 把 OMP AgentToolResult 转成 DSH ast_grep 工具输出。
 *
 * 此前适配层只回 `{text}`，卡片拿不到任何结构化数据；现在把引擎的
 * `displayContent`（分组显示文本）+ `files` + `matchCount` + `limitReached`
 * 一并带出，供 `presentationMeta` 投影成 search 卡（§4.6）。isError 仍抛错，
 * 报错文案不变。
 */
export function toAstGrepToolResult(result: AgentToolResult<any>): AstGrepToolOutput {
  const text = textOf(result, 'ast_grep')
  const details = detailsOf(result)
  return {
    text,
    ...(typeof details.matchCount === 'number' ? { matchCount: details.matchCount } : {}),
    ...(typeof details.fileCount === 'number' ? { fileCount: details.fileCount } : {}),
    ...(Array.isArray(details.files) ? { files: details.files.filter((entry): entry is string => typeof entry === 'string') } : {}),
    ...(typeof details.scopePath === 'string' ? { scopePath: details.scopePath } : {}),
    ...(details.limitReached === true || details.truncated === true ? { truncated: true } : {}),
    ...(typeof details.displayContent === 'string' ? { displayContent: details.displayContent } : {}),
    ...(typeof details.cwd === 'string' ? { cwd: details.cwd } : {}),
  }
}

/** Full execution path shared by `defineTool.execute` and unit tests. */
export async function executeAstGrepTool(exec: any, cfg: RuntimeConfig, args: any): Promise<AstGrepToolOutput> {
  const result = await new AstGrepTool(createOmpSession(exec, cfg)).execute(
    {
      pat: String(args.pat ?? ''),
      ...(args.path !== undefined ? { path: String(args.path) } : {}),
      ...(args.lang !== undefined ? { lang: String(args.lang) } : {}),
      ...(args.skip !== undefined ? { skip: Number(args.skip) } : {}),
    },
    exec?.signal,
  )
  return toAstGrepToolResult(result)
}

/**
 * Register the ast_grep tool. Argument shape matches OMP verbatim:
 * `pat` is a required AST pattern; `path` optionally selects files,
 * directories, or globs (semicolon-delimited list); `skip`
 * optionally skips the first N matches.
 */
export function registerAstGrep(ctx: Context, getConfig: () => RuntimeConfig): () => void {
  return ctx.tools.register(defineTool({
    name: 'ast_grep',
    // OMP 原版提示词（omp/prompts/tools/ast-grep.md verbatim），剔除 scout 提法。
    description: renderOmpPrompt(astGrepMd),
    parameters: {
      pat: { type: 'string', required: true, description: 'ast pattern to match' },
      path: {
        type: 'string',
        description: 'file, directory, or glob to search; semicolon-delimited list',
      } as any,
      lang: {
        type: 'string',
        description: 'language override, e.g. cpp for ambiguous .h files',
      } as any,
      skip: { type: 'number', description: 'matches to skip' },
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
          displayContent: { type: 'string' },
          cwd: { type: 'string' },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      // 卡片 meta：与 grep 同一份解析器（§4.6）。解析不出分组或没有匹配 → 不产 meta
      // （null，不能是 undefined：宿主对 undefined 判 non-lossless JSON 并改写成 isError）。
      presentationMeta: (_args: any, value: any) => (searchMatchesCardMeta(value) as any) ?? null,
    },
    async execute(args: any, exec: any) {
      return executeAstGrepTool(exec, getConfig(), args)
    },
    // 只读，和官方的搜索工具一样可以并行；不声明的话宿主会让同一批调用排队。
    isConcurrencySafe: () => true,
    presentCall: (args: any) => ({
      card: 'generic',
      title: `AST Grep ${String(args.pat ?? '')}`,
      kind: 'execute',
      rawInput: JSON.stringify({ pat: args.pat, path: args.path, lang: args.lang, skip: args.skip }),
    }),
  }))
}
