/**
 * Path spellings inside an edit payload.
 *
 * Every other tool resolves a path itself, so `/d/x`, `/mnt/d/x` and `/tmp/x`
 * work on Windows. The native edit engine resolves the payload's paths on its
 * own and knows none of those, so they are respelled before it sees them. In
 * the text modes a path sits in a header row; only a path the engine's own
 * inspector reports is touched, and only there, never in file content.
 */
import { editInspect, type EditInspection } from "@oh-my-pi/pi-natives";
import { normalizeWindowsPathAlias } from "../../shared/windows-path-alias.ts";
import type { EditMode } from "../utils/edit-mode.ts";

/** The rows that name a file, for each mode that takes one text. */
const HEADER_ROWS: Partial<Record<EditMode, RegExp>> = {
	apply_patch: /^\*\*\* (?:(?:Add|Update|Delete) File|Move to):.*$/gm,
	hashline: /^(?:\[|MV\s).*$/gm,
	sloppy: /^[ \t]*@@:open[ \t].*$/gm,
};

/** What a payload touches. One the inspector cannot parse names no files; the engine says what is wrong with it. */
export function inspectEditPayload(mode: EditMode, args: Record<string, unknown>): EditInspection {
	try {
		return editInspect(mode, JSON.stringify(args));
	} catch {
		return { paths: [], entries: [], fileOps: [] };
	}
}

/** The same payload with every path spelled the way the engine can open it. */
export function withNativePaths(
	mode: EditMode,
	args: Record<string, unknown>,
	platform: NodeJS.Platform = process.platform,
): Record<string, unknown> {
	if (platform !== "win32") return args;
	const headerRows = HEADER_ROWS[mode];
	if (headerRows !== undefined && typeof args.input === "string") {
		return { ...args, input: respellHeaders(args.input, headerRows, inspectEditPayload(mode, args)) };
	}
	return {
		...args,
		...(typeof args.path === "string" ? { path: normalizeWindowsPathAlias(args.path) } : {}),
		...(Array.isArray(args.edits) ? { edits: args.edits.map(respellRename) } : {}),
	};
}

function respellRename(entry: unknown): unknown {
	if (typeof entry !== "object" || entry === null || !("rename" in entry) || typeof entry.rename !== "string") return entry;
	return { ...entry, rename: normalizeWindowsPathAlias(entry.rename) };
}

function respellHeaders(input: string, headerRows: RegExp, { paths, fileOps }: EditInspection): string {
	const aliases = [...new Set([...paths, ...fileOps.flatMap(op => op.to ?? [])])]
		// Forward slashes, because a sloppy header may quote its path as JSON.
		.map(authored => ({ authored, native: normalizeWindowsPathAlias(authored).replaceAll("\\", "/") }))
		.filter(({ authored, native }) => authored.startsWith("/") && native !== authored)
		// A longer path may start with a shorter one.
		.sort((a, b) => b.authored.length - a.authored.length);
	if (aliases.length === 0) return input;
	return input.replace(headerRows, row => {
		const alias = aliases.find(({ authored }) => row.includes(authored));
		return alias === undefined ? row : row.replace(alias.authored, () => alias.native);
	});
}
