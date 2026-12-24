/**
 * DSH ast_edit tool — adapter that wires the OMP AST edit engine
 * (`src/tools/omp/tools/ast-edit.ts`) into DSH's `defineTool` contract.
 *
 * This file is pure glue. All edit logic lives in `omp/`; this adapter only:
 *  - builds an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - previews with `AstEditTool`, then applies in the same call,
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
import { resolveToCwd } from '../../omp/tools/path-utils.ts'
import { AstEditTool } from '../../omp/tools/ast-edit.ts'
// Web 卡片投影（plan web-tool-cards §4.3）：预览取引擎 displayContent，计数取 fileReplacements。
import { projectAstEditCardMeta } from '../../../web/host/ast-edit.ts'
import type { AstEditCardMeta } from '../../../web/contract.ts'
import astEditMd from '../../omp/prompts/tools/ast-edit.md' with { type: 'text' }
import type { AgentToolResult } from '../../omp/tools/tool-types.ts'

/**
 * ast_edit 卡片 value 字段（output.schema 镜像）。预览已按 AST_EDIT_META_MAX_BYTES
 * 在投影里截断，这里只做搬运，保证 meta 里不出现 undefined。
 */
function astEditCardFields(card: AstEditCardMeta): {
  preview: string
  files: { path: string; count: number }[]
  replacements: number
  applied: boolean
} {
  return {
    preview: card.preview,
    files: card.files,
    replacements: card.replacements,
    applied: card.applied,
  }
}

/** DSH ast_edit 工具输出形状（output.schema 镜像）。 */
export interface AstEditToolOutput {
  text: string
  preview?: string
  files?: { path: string; count: number }[]
  replacements?: number
  applied?: boolean
}

/** 预览将改写的文件（引擎给出的显示路径，相对会话目录）。 */
function stagedFilesOf(details: Record<string, unknown>): string[] {
  const replacements = details.fileReplacements as readonly { path: string }[] | undefined
  return replacements?.map(entry => entry.path) ?? []
}

function toAstEditOutput(result: AgentToolResult<any>, details: Record<string, unknown>): AstEditToolOutput {
  const text = textOf(result, 'ast_edit')
  const card = projectAstEditCardMeta(details)
  return card === null ? { text } : { text, ...astEditCardFields(card) }
}

/**
 * 预览后在同一次调用里落盘（plan.md 拍板#14）：DSH 没有让模型二次确认的通道，
 * 所以引擎给出预览后立即应用。
 */
export async function executeAstEditTool(exec: any, cfg: RuntimeConfig, args: any): Promise<AstEditToolOutput> {
  const session = createOmpSession(exec, cfg)
  const preview = await new AstEditTool(session).preview(
    { ops: Array.isArray(args.ops) ? args.ops : [], paths: Array.isArray(args.paths) ? args.paths : [] },
    exec.signal,
  )
  const previewDetails = detailsOf(preview.result)
  if (preview.apply === undefined) return toAstEditOutput(preview.result, previewDetails)

  // Rust 引擎重新读取并原地改写文件，字节不经过变更端口：占住全部文件，逐个过关后再动手。
  const { apply } = preview
  const staged = stagedFilesOf(previewDetails).map(file => resolveToCwd(file, session.cwd))
  const applied = await createFileMutations(cfg).hold(staged, async (files) => {
    for (const file of staged) await files.admitInPlace(file)
    return apply()
  }, exec.signal)
  // 只有预览带 displayContent，卡片用它的显示文本。
  return toAstEditOutput(applied, { ...detailsOf(applied), displayContent: previewDetails.displayContent })
}

/**
 * Register the ast_edit tool. Argument shape matches OMP verbatim:
 * `ops` is a non-empty array of `{ pat, out }` rewrite rules, and `paths` is a
 * non-empty array of files, directories, globs, or internal URLs.
 */
export function registerAstEdit(ctx: Context, getConfig: () => RuntimeConfig): () => void {
  return ctx.tools.register(defineTool({
    name: 'ast_edit',
    // OMP 原版提示词（omp/prompts/tools/ast-edit.md verbatim），xd:// 预演
    // 确认句替换为 DSH 预览后自动落盘语义（拍板#14）。
    description: renderOmpPrompt(astEditMd, {
      adapt: [[
        '- Matches are STAGED as a proposal, not applied: finalize by writing a one-sentence reason to `xd://resolve` (apply) or `xd://reject` (discard).',
        '- Matches are STAGED as a preview, then automatically applied in the same call (DSH auto-apply after preview).',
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
              preview: value.preview,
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
