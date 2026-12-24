/**
 * Staged actions: a tool shows what it would do, a second call does it or drops it.
 *
 * Subset of upstream `tools/resolve.ts` and `session/tool-choice-queue.ts` (v19.6.0). DSH deviations:
 * upstream's `resolve` and `reject` are tools only, not `bash` commands as well, and named after the
 * one tool that stages anything, since other plugins may register names as common as those;
 * plan mode's `propose` is left out; and the host cannot force a tool choice, so what upstream's
 * agent loop does about a preview the model ignores lives in `bridge/pending-gate.ts`.
 */
import { errorMessage } from "@oh-my-pi/pi-utils";
import { ToolError } from "./tool-errors.ts";
import { getToolConversationState, type ToolStateOwner } from "./tool-state.ts";
import type { AgentToolResult } from "./tool-types.ts";

/** Tool name for applying a staged action. */
export const APPLY_TOOL_NAME = "ast_edit_apply";

/** Tool name for discarding a staged action. */
export const DISCARD_TOOL_NAME = "ast_edit_discard";

/** Resolution applied to a staged action. */
export type ResolveAction = "apply" | "discard";

/** Details payload carried on the result of settling a staged action. */
export interface ResolveDetails {
	action: ResolveAction;
	reason: string;
	sourceToolName?: string;
	label?: string;
	sourceResultDetails?: unknown;
}

interface StagedAction {
	label: string;
	sourceToolName: string;
	apply(reason: string): Promise<AgentToolResult<unknown>>;
}

/** A staged action under its own id, so stacked previews never clobber one another. */
export interface PendingAction extends StagedAction {
	id: string;
}

/** Model-visible banner on a staged preview: its diff matches applied-edit output, so without it the model reads the change as applied. */
export const PREVIEW_PENDING_NOTICE =
	`Staged as a proposal — files NOT modified yet. To apply: call the \`${APPLY_TOOL_NAME}\` tool with a one-sentence \`reason\`. To discard: call the \`${DISCARD_TOOL_NAME}\` tool with a one-sentence \`reason\`.`;

/** Result of a call that was not run because a preview is still pending. */
export const PENDING_ACTION_NOTICE = `Not executed: call the \`${APPLY_TOOL_NAME}\` or \`${DISCARD_TOOL_NAME}\` tool to resolve the pending action before using other tools.`;

let pendingPreviewSeq = 0;

/** Stage an action until it is applied or discarded. */
export function queueResolveHandler(session: ToolStateOwner, action: StagedAction): void {
	const state = getToolConversationState(session);
	const id = `pending-action:${action.sourceToolName}:${pendingPreviewSeq++}`;
	state.pendingActions = [...(state.pendingActions ?? []), { ...action, id }];
}

/** The staged action the next apply or discard is about: the most recent one. */
export function peekPendingAction(session: ToolStateOwner): PendingAction | undefined {
	return getToolConversationState(session).pendingActions?.at(-1);
}

/** Apply or discard the pending staged action; with nothing pending, discarding succeeds (the end-state holds) and applying fails. */
export async function resolvePendingAction(
	session: ToolStateOwner,
	action: ResolveAction,
	rawReason: string,
): Promise<AgentToolResult<ResolveDetails>> {
	const reason = rawReason.trim();
	const pending = peekPendingAction(session);
	if (pending === undefined) {
		if (action === "apply") {
			throw new ToolError(
				`No pending action to apply — \`${APPLY_TOOL_NAME}\` is only valid while a staged preview is pending.`,
			);
		}
		return {
			content: [{ type: "text", text: "Nothing to discard; no pending action remains." }],
			details: { action, reason },
		};
	}

	const { sourceToolName, label } = pending;
	const details: ResolveDetails = { action, reason, sourceToolName, label };
	// Taken before it runs, so a second call in the same message cannot run it again.
	remove(session, pending);
	if (action === "discard") {
		return { content: [{ type: "text", text: `Discarded: ${label}. Reason: ${reason}` }], details };
	}
	try {
		const result = await pending.apply(reason);
		return { ...result, details: { ...details, ...(result.details != null ? { sourceResultDetails: result.details } : {}) } };
	} catch (error) {
		// Keep the preview pending under the same id so the model can discard it, or fix the cause and retry.
		const state = getToolConversationState(session);
		state.pendingActions = [...(state.pendingActions ?? []), pending];
		if (error instanceof ToolError) throw error;
		throw new ToolError(`Apply failed: ${errorMessage(error)}`);
	}
}

function remove(session: ToolStateOwner, action: PendingAction): void {
	const state = getToolConversationState(session);
	state.pendingActions = state.pendingActions?.filter(pending => pending.id !== action.id);
}
