/**
 * Every file an edit may touch, known before the edit starts, so all of them
 * can be held for as long as it runs.
 *
 * The payload names its files, but the engine corrects a name that does not
 * exist: `hello.txt` lands in `src/hello.txt` when only that one fits. Which file
 * it picks is asked of the engine's own preview, and only in that case.
 */
import * as fs from "node:fs";
import { untilAborted } from "@oh-my-pi/pi-utils";
import { EditSession, editInspect, type EditInspection } from "@oh-my-pi/pi-natives";
import type { ToolSession } from "../sdk.ts";
import { resolveToCwd } from "../tools/path-utils.ts";
import type { EditMode } from "../utils/edit-mode.ts";
import { getEditStore } from "./file-snapshot-store.ts";
import { buildNativeEditPolicy } from "./native-policy.ts";

/** Absolute paths of every section and of the destinations of moves (upstream `#writtenTargets`). */
export async function editTargets(
	session: ToolSession,
	mode: EditMode,
	argsJson: string,
	signal?: AbortSignal,
): Promise<string[]> {
	const { paths, fileOps } = inspect(mode, argsJson);
	const sections = filesystemPaths(paths, session.cwd);
	const destinations = filesystemPaths(fileOps.flatMap(op => op.to ?? []), session.cwd);
	const corrected = sections.every(section => fs.existsSync(section))
		? []
		: filesystemPaths(await previewedPaths(session, mode, argsJson, signal), session.cwd);
	return [...sections, ...destinations, ...corrected];
}

/** A payload the inspector cannot parse names no files; the engine says what is wrong with it. */
function inspect(mode: EditMode, argsJson: string): EditInspection {
	try {
		return editInspect(mode, argsJson);
	} catch {
		return { paths: [], entries: [], fileOps: [] };
	}
}

/** A target that is not a filesystem path is left out; the engine refuses it with its own message. */
function filesystemPaths(targets: readonly string[], cwd: string): string[] {
	return targets.flatMap(target => {
		try {
			return [resolveToCwd(target, cwd)];
		} catch {
			return [];
		}
	});
}

/** The files as the engine resolved them. It always sends one last batch after `finish()`; nothing is written. */
async function previewedPaths(
	session: ToolSession,
	mode: EditMode,
	argsJson: string,
	signal: AbortSignal | undefined,
): Promise<string[]> {
	const { promise: previewed, resolve } = Promise.withResolvers<string[]>();
	const preview = new EditSession(getEditStore(session), buildNativeEditPolicy(session, mode), (error, batch) => {
		if (error) resolve([]);
		else if (!batch.streaming) resolve(batch.files.map(file => file.path));
	});
	try {
		preview.setArgsJson(argsJson);
		preview.finish();
		return await untilAborted(signal, previewed);
	} finally {
		preview.close();
	}
}
