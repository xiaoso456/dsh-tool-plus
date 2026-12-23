import * as path from "node:path";
import { notebookToEditableText } from "@oh-my-pi/pi-natives";
import { isEnoent } from "@oh-my-pi/pi-utils";

export function isNotebookPath(filePath: string): boolean {
	return path.extname(filePath).toLowerCase() === ".ipynb";
}

/**
 * Decode a notebook for display and for hashline anchoring.
 *
 * The decode is the **engine's own codec** — `pi-natives`
 * `notebookToEditableText`, the same call upstream's read tool makes
 * (`refs/oh-my-pi/packages/coding-agent/src/tools/read.ts:1599`) — not a
 * second TS implementation. That matters beyond tidiness: `read` mints the
 * hashline tag over this projection and the edit engine validates the live
 * file by projecting it the same way (`crates/pi-edit/src/files.rs:138-142`),
 * so once both sides run the same code their agreement is structural. A
 * hand-maintained copy can only *resemble* the engine, and the first
 * divergence (BOM handling, cell escaping, cell join) silently turns every
 * edit into "file changed between read and edit".
 *
 * Error text is identical to the previous TS decoder, verified over the whole
 * corpus including BOM and every failure shape: the Rust `NotebookError`
 * `Display` strings are verbatim ports. Only ENOENT is ours, because the read
 * has to happen here to keep the `File not found: <display>` message the
 * `read` tool and the patch/replace modes rely on.
 */
export async function readEditableNotebookText(absolutePath: string, displayPath: string): Promise<string> {
	let json: string;
	try {
		json = await Bun.file(absolutePath).text();
	} catch (error) {
		if (isEnoent(error)) throw new Error(`File not found: ${displayPath}`);
		throw error;
	}
	return notebookToEditableText(json, displayPath);
}
