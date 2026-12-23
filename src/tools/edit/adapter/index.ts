/**
 * DSH edit tool — thin adapter that wires all 5 native OMP edit modes
 * (`replace`, `patch`, `apply_patch`, `hashline`, `sloppy`) in
 * `@oh-my-pi/pi-natives` (`EditSession`) into DSH's `defineTool` contract.
 *
 * Responsibilities:
 *  - build an OMP `ToolSession` from the DSH exec context + tool-plus config,
 *  - expose only the configured mode's parameter table and native description,
 *  - dispatch execution by call shape to the unified Rust `EditSession` runner,
 *  - project the engine's diff onto DSH's edit card metadata.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { editDescription } from '@oh-my-pi/pi-natives'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { createFileMutations } from '../../bridge/file-mutations.ts'
import { createOmpSession } from '../../bridge/session.ts'
import type { CardDiffHunk } from '../../../web/contract.ts'
import { projectEditCardMeta } from '../../../web/host/edit.ts'
import { executeNativeEdit } from '../../omp/edit/native-execute.ts'
import type { EditMode } from '../../omp/utils/edit-mode.ts'
import { type PromptAdaptation, renderOmpPrompt } from '../../shared/omp-prompt.ts'
import { normalizeWindowsUnixTmpPath } from '../../shared/windows-tmp-path.ts'

/** The native description of `mode`, naming only tools DSH has registered. */
function editDescriptionForMode(mode: EditMode, astEditEnabled: boolean): string {
  const adapt: PromptAdaptation[] = []
  // The tool is always called `edit` here, whatever the mode.
  if (mode === 'apply_patch') adapt.push(['call `apply_patch` directly', 'call `edit` directly'])
  if (mode === 'replace' && !astEditEnabled) adapt.push(['; `ast_edit` for structure-aware codemods', ''])
  return renderOmpPrompt(editDescription(mode), { adapt })
}

/** Expose only the active edit mode's parameter table. */
function editParametersForMode(mode: EditMode): Record<string, any> {
  if (mode === 'patch') {
    return {
      path: { type: 'string', required: true, description: 'Path to the file to edit; applies to every entry.' },
      edits: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            op: { type: 'string', enum: ['update', 'create', 'delete'], description: 'Operation; defaults to update.' },
            rename: { type: 'string', description: 'New path for update (moves the file).' },
            diff: { type: 'string', description: 'Unified hunks for update; full file content for create; omitted for delete.' },
          },
        },
        description: 'One or more edits applied to the path, in order.',
      },
    }
  }
  if (mode === 'replace') {
    return {
      path: { type: 'string', required: true, description: 'Path to the file to edit' },
      old_string: { type: 'string', required: true, description: 'Literal text to replace; must appear exactly once unless replace_all is true' },
      new_string: { type: 'string', required: true, description: 'Replacement text; pass an empty string to delete' },
      replace_all: { type: 'boolean', description: 'Replace all occurrences instead of requiring exactly one' },
    }
  }
  if (mode === 'apply_patch') {
    return {
      input: { type: 'string', required: true, description: 'Codex *** Begin Patch envelope' },
    }
  }
  if (mode === 'sloppy') {
    return {
      input: { type: 'string', required: true, description: 'Sloppy anchored edit patch (@@:open ...)' },
    }
  }
  return {
    input: { type: 'string', required: true, description: 'Hashline patch input' },
  }
}

/** DSH edit tool output shape (mirrors output.schema). */
export interface EditToolOutput {
  text: string
  diffs?: CardDiffHunk[]
}

const APPLY_PATCH_RE = /^\s*\*\*\* Begin Patch/
const SLOPPY_PATCH_RE = /^\s*@@:open\s+/
const HASHLINE_HEADER_RE = /^\s*\[[^\]#\r\n]+#[0-9A-Fa-f]{4}\]/

function resolveInputMode(input: string, configuredMode: EditMode): 'apply_patch' | 'sloppy' | 'hashline' {
  if (APPLY_PATCH_RE.test(input)) return 'apply_patch'
  if (SLOPPY_PATCH_RE.test(input)) return 'sloppy'
  if (HASHLINE_HEADER_RE.test(input)) return 'hashline'
  return configuredMode === 'apply_patch' || configuredMode === 'sloppy' ? configuredMode : 'hashline'
}

interface ResolvedEditCall {
  mode: EditMode
  payload: Record<string, unknown>
}

function resolveEditCall(args: any, configuredMode: EditMode): ResolvedEditCall {
  if (typeof args.input === 'string' && args.input.trim().length > 0) {
    return {
      mode: resolveInputMode(args.input, configuredMode),
      payload: { input: args.input },
    }
  }

  const rawPath: string = args.file_path ?? args.path ?? ''
  if (!rawPath || typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new Error('path (or file_path) must be a non-empty string')
  }
  const filePath = normalizeWindowsUnixTmpPath(rawPath)

  if (Array.isArray(args.edits) && args.edits.length > 0) {
    const edits = args.edits.map((entry: any) =>
      entry && typeof entry === 'object' && typeof entry.rename === 'string'
        ? { ...entry, rename: normalizeWindowsUnixTmpPath(entry.rename) }
        : entry,
    )
    return {
      mode: 'patch',
      payload: { path: filePath, edits },
    }
  }

  if (typeof args.old_string === 'string') {
    if (typeof args.new_string !== 'string') {
      throw new Error('edit: new_string is required when old_string is provided; pass "" to delete.')
    }
    return {
      mode: 'replace',
      payload: {
        path: filePath,
        old_string: args.old_string,
        new_string: args.new_string,
        ...(typeof args.replace_all === 'boolean' ? { replace_all: args.replace_all } : {}),
      },
    }
  }

  throw new Error('edit: provide old_string/new_string, edits, or input')
}

/** Full execution path shared by `defineTool.execute` and unit tests. */
export async function executeEditTool(
  exec: any,
  cfg: RuntimeConfig,
  args: any,
  ctx: Context | null,
): Promise<EditToolOutput> {
  const session = createOmpSession(exec, cfg)
  const configuredMode = cfg.editMode

  const { mode, payload } = resolveEditCall(args, configuredMode)
  const { text, files } = await executeNativeEdit({
    session,
    mode,
    args: payload,
    signal: exec?.signal,
    mutations: createFileMutations(ctx, exec, cfg),
  })
  const diffs = projectEditCardMeta(files)?.diffs
  return diffs === undefined ? { text } : { text, diffs }
}

/**
 * Register the edit tool. Exposed description and parameters follow `editMode`
 * (`replace` / `patch` / `apply_patch` / `hashline` / `sloppy`); execution
 * dispatches by call shape onto the unified native Rust `EditSession`.
 */
export function registerEdit(ctx: Context, getConfig: () => RuntimeConfig): () => void {
  const cfg = getConfig()
  const editMode = cfg.editMode
  return ctx.tools.register(defineTool({
    name: 'edit',
    description: editDescriptionForMode(editMode, cfg.astEditEnabled),
    parameters: editParametersForMode(editMode),
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          diffs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                oldText: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
                newText: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args: any, value: any) => [{ type: 'text', text: String(value.text ?? '') }],
      presentationMeta: (_args: any, value: any) =>
        (Array.isArray(value?.diffs) && value.diffs.length > 0
          ? { kind: 'edit', diffs: value.diffs }
          : null) as any,
    },
    async execute(args: any, exec: any) {
      return executeEditTool(exec, getConfig(), args, ctx)
    },
  }))
}
