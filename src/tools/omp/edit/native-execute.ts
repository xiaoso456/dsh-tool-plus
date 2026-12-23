/**
 * Runs one edit call through the native engine, for all five edit modes.
 *
 * The engine stages the whole payload, then hands every landed change to the
 * writer (`native-writer.ts`). A refusal comes back as an outcome whose text is
 * written for the model; it is raised unchanged.
 */
import { EditSession } from "@oh-my-pi/pi-natives";
import type { ToolSession } from "../sdk.ts";
import type { FileMutations } from "../tools/file-mutations.ts";
import { ToolError } from "../tools/tool-errors.ts";
import type { EditMode } from "../utils/edit-mode.ts";
import { getEditStore } from "./file-snapshot-store.ts";
import { buildNativeEditPolicy } from "./native-policy.ts";
import { createEditWriter } from "./native-writer.ts";

export interface ExecuteNativeEditOptions {
	session: ToolSession;
	mode: EditMode;
	args: Record<string, unknown>;
	signal?: AbortSignal;
	mutations: FileMutations;
}

/** One file an edit changed. */
export interface EditedFile {
	/** Absolute path after the edit; for a move, the destination. */
	path: string;
	/** Numbered diff: `<sign><line>|<content>` rows. */
	diff: string;
	moved: boolean;
}

export interface EditResult {
	/** The model-facing text. */
	text: string;
	files: EditedFile[];
}

/** A failure half way through a multi-file edit must say what is already on disk. */
function withLandedSections(message: string, landedPaths: readonly string[]): string {
	return landedPaths.length === 0 ? message : `${message} Sections already written: ${landedPaths.join(", ")}.`;
}

export async function executeNativeEdit(options: ExecuteNativeEditOptions): Promise<EditResult> {
	const { session, mode, args, signal, mutations } = options;
	const editSession = new EditSession(getEditStore(session), buildNativeEditPolicy(session, mode));
	try {
		editSession.setArgsJson(JSON.stringify(args));
		editSession.finish();

		const writer = createEditWriter({ session, mutations, signal });
		const outcome = await editSession.apply({ lspFlush: false }, writer);
		if (outcome.isError) throw new ToolError(withLandedSections(outcome.text, writer.landedPaths));
		return {
			text: outcome.text,
			files: outcome.files.map(file => ({
				path: file.moveTo ?? file.path,
				diff: file.diff,
				moved: file.moveTo !== undefined,
			})),
		};
	} finally {
		editSession.close();
	}
}
