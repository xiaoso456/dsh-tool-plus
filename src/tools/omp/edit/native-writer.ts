/**
 * DSH write callback for the native edit engine.
 *
 * `EditSession.apply(request, writer)` stages the payload in Rust and hands
 * every landed change back to the host as an {@link EditWriteRequest}; the host
 * owns the bytes. This module maps those requests onto the {@link FileMutations}
 * port and keeps three contracts:
 *
 * - **verbatim content** — `EditWriteRequest.content` is the final byte
 *   sequence, notebook nbformat JSON included (the engine serializes it itself).
 *   Re-serializing it here makes every `.ipynb` edit throw.
 * - **auto-generated guard** — the engine reads files itself, so the guard runs
 *   here, right before the bytes land.
 * - **landed-file record** — see {@link EditWriter.landedPaths}.
 *
 * Plan mode has no hard write gate in DSH and there is no LSP layer, so
 * upstream's counterparts of both are absent by design.
 */
import type { EditWriteRequest, EditWriteResponse } from "@oh-my-pi/pi-natives";
import type { ToolSession } from "../sdk.ts";
import { assertEditableFile } from "../tools/auto-generated-guard.ts";
import type { FileMutations } from "../tools/file-mutations.ts";
import { ToolError } from "../tools/tool-errors.ts";

/** Wiring for {@link createEditWriter}. */
export interface EditWriterOptions {
	session: ToolSession;
	/** The host's file-mutation port. */
	mutations: FileMutations;
	signal?: AbortSignal;
}

/** The `writer` argument for `EditSession.apply`, carrying the landed-file record alongside the callback. */
export interface EditWriter {
	/** Error-first by native signature; `error` is only used by the preview channel, never by writes. */
	(error: Error | null, request: EditWriteRequest): Promise<EditWriteResponse>;
	/**
	 * Display paths (the authored form; for a move the *source*) of every file this apply wrote, in order.
	 *
	 * The engine calls the writer once per file and aborts on the first throw, so after a rejected payload
	 * this holds exactly the sections already on disk — `executeNativeEdit` puts them in the error.
	 */
	readonly landedPaths: readonly string[];
}

/** Build the `writer` argument for `EditSession.apply`. Only successful writes are recorded as landed. */
export function createEditWriter({ session, mutations, signal }: EditWriterOptions): EditWriter {
	const landedPaths: string[] = [];

	const land = async (request: EditWriteRequest): Promise<string> => {
		if (request.op === "delete") {
			await mutations.remove(request.path, signal);
			return "";
		}
		if (request.content === undefined) {
			throw new ToolError(`Native edit ${request.op} request omitted content`, { path: request.path });
		}
		if (request.op === "move") {
			if (!request.moveTo) {
				throw new ToolError("Native edit move request omitted destination", { path: request.path });
			}
			// The destination is what lands, so the guard keys off it; the request
			// carries no display path for it, so its own path is the display form.
			await assertEditableFile(request.moveTo, request.moveTo, session.settings);
			// Destination first: a failed write must not destroy the original.
			await mutations.writeText(request.moveTo, request.content, signal);
			await mutations.remove(request.path, signal);
			return request.content;
		}
		await assertEditableFile(request.path, request.displayPath, session.settings);
		await mutations.writeText(request.path, request.content, signal);
		return request.content;
	};

	const writer = async (_error: Error | null, request: EditWriteRequest): Promise<EditWriteResponse> => {
		const written = await land(request);
		landedPaths.push(request.displayPath);
		return { written };
	};
	return Object.assign(writer, { landedPaths });
}
