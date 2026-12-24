/**
 * DSH `ast_edit_apply` / `ast_edit_discard` tools — upstream's `resolve` and `reject`: write or drop
 * the preview `ast_edit` staged. The mechanism lives in `omp/tools/resolve.ts`; what happens when the
 * model ignores a preview, in `bridge/pending-gate.ts`.
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { textOf } from '../../bridge/result.ts'
import { conversationStateOf, type DshExec } from '../../bridge/session.ts'
import { APPLY_TOOL_NAME, DISCARD_TOOL_NAME, resolvePendingAction, type ResolveAction } from '../../omp/tools/resolve.ts'

const SETTLING_TOOLS = [
  { action: 'apply', name: APPLY_TOOL_NAME, verb: 'Apply', gerund: 'applying' },
  { action: 'discard', name: DISCARD_TOOL_NAME, verb: 'Discard', gerund: 'discarding' },
] as const

export async function settleAstEdit(exec: DshExec | undefined, action: ResolveAction, reason: string): Promise<{ text: string }> {
  const result = await resolvePendingAction({ state: conversationStateOf(exec?.agent?.session) }, action, reason)
  return { text: textOf(result, action === 'apply' ? APPLY_TOOL_NAME : DISCARD_TOOL_NAME) }
}

export function registerAstEditSettling(ctx: Context): () => void {
  const disposers = SETTLING_TOOLS.map(({ action, name, verb, gerund }) => ctx.tools.register(defineTool({
    name,
    description: `${verb} the pending \`ast_edit\` preview, giving a one-sentence reason.`,
    parameters: {
      reason: { type: 'string', required: true, description: `One-sentence reason for ${gerund} the pending preview.` },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
      render: (_args: any, value: any) => [{ type: 'text', text: value.text }],
    },
    execute: (args: any, exec: any) => settleAstEdit(exec, action, String(args.reason)),
    presentCall: (args: any) => ({ card: 'generic', title: `${verb} AST Edit: ${String(args.reason)}`, kind: 'execute', rawInput: JSON.stringify(args) }),
  })))
  return () => { for (const dispose of disposers) dispose() }
}
