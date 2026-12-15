/**
 * Unified native edit runner backed by `@oh-my-pi/pi-natives` (`EditSession`).
 *
 * Drives ALL 5 edit modes (`replace`, `patch`, `apply_patch`, `hashline`,
 * `sloppy`) through a single Rust engine seam:
 * 1. build `EditPolicy` (`buildNativeEditPolicy(session, mode)`),
 * 2. build DSH's sandbox-routed writer (`createHashlineWriter`),
 * 3. hand `EditSession.apply` the JSON payload,
 * 4. shape `EditApplyOutcome` into `AgentToolResult<EditToolDetails>`.
 */
import type { AgentToolResult } from "@oh-my-pi/pi-agent-core";
import { outputMeta } from "../../edit/adapter/tools/output-meta";
import {
	EditSession,
	getEditStore,
	MismatchError,
	type EditApplyOutcome,
	type EditFileOutcome,
} from "../../hashline/native/index.ts";
import { buildNativeEditPolicy } from "../../hashline/native/policy.ts";
import { createHashlineWriter } from "../../hashline/native/writer.ts";
import type { ToolSession } from "../tools/index.ts";
import type { WritethroughCallback } from "../tools/writethrough.ts";
import type { EditMode } from "../utils/edit-mode.ts";
import type { EditToolDetails, EditToolPerFileResult, Operation } from "./details";
import { pruneOversizedEditSnapshots } from "./snapshot-details";

export interface ExecuteNativeEditOptions {
	session: ToolSession;
	mode: EditMode;
	args: Record<string, unknown>;
	signal?: AbortSignal;
	writethrough: WritethroughCallback;
}

function toOperation(op: string): Operation {
	if (op === "create" || op === "update" || op === "delete") return op;
	throw new Error(`Unexpected native edit op: ${op}`);
}

function toPerFileResult(file: EditFileOutcome): EditToolPerFileResult {
	return pruneOversizedEditSnapshots({
		path: file.moveTo ?? file.path,
		diff: file.diff,
		firstChangedLine: file.firstChangedLine,
		op: toOperation(file.op),
		move: file.moveTo,
		sourcePath: file.moveTo ? file.displayPath : undefined,
		oldText: file.oldText,
		newText: file.newText,
	});
}

function renderOutcome(outcome: EditApplyOutcome): AgentToolResult<EditToolDetails> {
	const files = outcome.files;
	const content: AgentToolResult<EditToolDetails>["content"] = [{ type: "text", text: outcome.text }];

	if (files.length === 1) {
		const file = files[0]!;
		return {
			content,
			details: pruneOversizedEditSnapshots({
				diff: file.diff,
				firstChangedLine: file.firstChangedLine,
				op: toOperation(file.op),
				move: file.moveTo,
				path: file.moveTo ?? file.path,
				sourcePath: file.moveTo ? file.displayPath : undefined,
				oldText: file.oldText,
				newText: file.newText,
				meta: outputMeta().get(),
			}),
		};
	}

	return {
		content,
		details: pruneOversizedEditSnapshots({
			diff: files
				.map(file => file.diff)
				.filter(Boolean)
				.join("\n"),
			perFileResults: files.map(toPerFileResult),
		}),
	};
}

/**
 * Re-attach the "which sections already landed" breadcrumb when a multi-file
 * apply fails mid-way after writing one or more earlier files.
 */
function withLandedSections(message: string, landedPaths: readonly string[]): string {
	if (landedPaths.length === 0) return message;
	return `${message} Sections already written: ${landedPaths.join(", ")}.`;
}

export async function executeNativeEdit(options: ExecuteNativeEditOptions): Promise<AgentToolResult<EditToolDetails>> {
	const { session, mode, args, signal, writethrough } = options;
	const editSession = new EditSession(getEditStore(session), buildNativeEditPolicy(session, mode));
	try {
		editSession.setArgsJson(JSON.stringify(args));
		editSession.finish();

		const writer = createHashlineWriter({ session, writethrough, signal });
		const outcome = await editSession.apply({ lspFlush: false }, writer);

		if (outcome.isError) {
			throw new MismatchError(withLandedSections(outcome.text, writer.landedPaths));
		}

		return renderOutcome(outcome);
	} finally {
		editSession.close();
	}
}
