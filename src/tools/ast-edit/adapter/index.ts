/**
 * DSH ast_edit tool — adapter that wires the OMP AST edit engine
 * (`src/tools/omp/tools/ast-edit.ts`) into DSH's `defineTool` contract.
 *
 * This file is pure glue. All edit logic lives in `omp/`; this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - runs `AstEditTool`, which stages the rewrite (`settle.ts` finishes it),
 *  - converts the `AgentToolResult` back to a DSH tool result.
 *
 * Parameter shape is OMP-native (`ops[{pat,out}]` + `paths[]`), mirroring
 * `tools/ast-edit.ts` verbatim (plan.md 拍板#11 keeps this shape). No TUI/ACP
 * rendering happens in DSH; the model-facing `result.text` is surfaced directly.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { createFileMutations } from '../../bridge/file-mutations.ts'
import { detailsOf, textOf } from '../../bridge/result.ts'
import { createOmpSession } from '../../bridge/session.ts'
import { renderOmpPrompt } from '../../shared/omp-prompt.ts'
import { AstEditTool } from '../../omp/tools/ast-edit.ts'
import { APPLY_TOOL_NAME, DISCARD_TOOL_NAME } from '../../omp/tools/resolve.ts'
// Web 卡片投影（plan web-tool-cards §4.3）：预览取引擎 displayContent，计数取 fileReplacements。
import { projectAstEditCardMeta } from '../../../web/host/ast-edit.ts'
import type { AstEditCardMeta, CardDiffHunk } from '../../../web/contract.ts'
import astEditMd from '../../omp/prompts/tools/ast-edit.md' with { type: 'text' }

/**
 * ast_edit 卡片 value 字段（output.schema 镜像）。预览已按 AST_EDIT_META_MAX_BYTES
 * 在投影里截断，这里只做搬运，保证 meta 里不出现 undefined。
 */
function astEditCardFields(card: AstEditCardMeta): {
  preview: string
  diffs?: CardDiffHunk[]
  files: { path: string; count: number }[]
  replacements: number
  applied: boolean
} {
  return {
    preview: card.preview,
    ...card.diffs === undefined ? {} : { diffs: card.diffs },
    files: card.files,
    replacements: card.replacements,
    applied: card.applied,
  }
}

/** DSH ast_edit 工具输出形状（output.schema 镜像）。 */
export interface AstEditToolOutput {
  text: string
  preview?: string
  diffs?: CardDiffHunk[]
  files?: { path: string; count: number }[]
  replacements?: number
  applied?: boolean
}

/** 只给预览；写入由 `ast_edit_apply` 触发（见 `settle.ts`）。 */
export async function executeAstEditTool(exec: any, cfg: RuntimeConfig, args: any): Promise<AstEditToolOutput> {
  const result = await new AstEditTool(createOmpSession(exec, cfg), createFileMutations(cfg)).execute(
    { ops: Array.isArray(args.ops) ? args.ops : [], paths: Array.isArray(args.paths) ? args.paths : [] },
    exec.signal,
  )
  const text = textOf(result, 'ast_edit')
  const card = projectAstEditCardMeta(detailsOf(result))
  return card === null ? { text } : { text, ...astEditCardFields(card) }
}

/**
 * Register the ast_edit tool. Argument shape matches OMP verbatim:
 * `ops` is a non-empty array of `{ pat, out }` rewrite rules, and `paths` is a
 * non-empty array of files, directories, globs, or internal URLs.
 */
export function registerAstEdit(ctx: Context, getConfig: () => RuntimeConfig): () => void {
  return ctx.tools.register(defineTool({
    name: 'ast_edit',
    description: renderOmpPrompt(astEditMd, {
      adapt: [[
        'finalize with `resolve <one-sentence reason>` (apply) or `reject <reason>` (discard).',
        `finalize by calling the \`${APPLY_TOOL_NAME}\` or the \`${DISCARD_TOOL_NAME}\` tool, each with a one-sentence \`reason\`.`,
      ]],
    }),
    parameters: {
      ops: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            pat: { type: 'string', required: true, description: 'ast pattern to match' },
            out: { type: 'string', required: true, description: 'replacement template' },
          },
        },
        description: 'rewrite ops',
      } as any,
      paths: {
        type: 'array',
        required: true,
        items: { type: 'string' },
        description: 'files, directories, or globs to rewrite',
      } as any,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          preview: { type: 'string' },
          diffs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                oldText: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
                newText: { type: 'string', required: true },
              },
            },
          },
          files: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                count: { type: 'integer', required: true },
              },
            },
          },
          replacements: { type: 'integer' },
          applied: { type: 'boolean' },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      // ast_edit 卡片 meta（preview/files/replacements/applied）；无预览 → 不产 meta
      // （null，不能是 undefined：宿主对 undefined 判 non-lossless JSON 并改写成 isError）。
      presentationMeta: (_args: any, value: any) =>
        (typeof value?.preview === 'string' && value.preview !== ''
          ? {
              kind: 'ast_edit',
              // 有 diffs 时不再重复带预览原文，两份都带会超出 meta 上限。
              ...Array.isArray(value.diffs) ? { preview: '', diffs: value.diffs } : { preview: value.preview },
              files: Array.isArray(value.files) ? value.files : [],
              replacements: typeof value.replacements === 'number' ? value.replacements : 0,
              applied: value.applied === true,
            }
          : null) as any,
    },
    async execute(args: any, exec: any) {
      return executeAstEditTool(exec, getConfig(), args)
    },
    presentCall: (args: any) => ({
      card: 'generic',
      title: `AST Edit ${String((args.paths ?? []).length)} path(s)`,
      kind: 'execute',
      rawInput: JSON.stringify({ ops: args.ops, paths: args.paths }),
    }),
  }))
}
