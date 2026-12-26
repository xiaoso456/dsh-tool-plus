/**
 * `!glob` entries of the `path` list of `grep` and `glob`: telling them apart from real paths, and
 * rebasing them from cwd onto each root the native search walks.
 */
import * as path from "node:path";
import { resolveToCwd } from "./path-utils.ts";
import { probeLiteralPathExists, splitPathAndSelPreferringLiteral } from "./win-path-fixes.ts";

/**
 * Whether an entry excludes rather than names a path: it starts with `!` and
 * nothing by that name exists. An inconclusive probe keeps it a path, whose
 * error the search then reports.
 */
async function isExclusionEntry(entry: string, cwd: string): Promise<boolean> {
	if (!entry.startsWith("!")) return false;
	const { path: literal } = await splitPathAndSelPreferringLiteral(entry, cwd);
	return (await probeLiteralPathExists(literal, cwd)) === "missing";
}

/** Split `path` entries into what to search and what to leave out (without the `!`). */
export async function splitExclusions(
	entries: readonly string[],
	cwd: string,
): Promise<{ targets: string[]; exclusions: string[] }> {
	const targets: string[] = [];
	const exclusions: string[] = [];
	for (const entry of entries) {
		if (await isExclusionEntry(entry, cwd)) exclusions.push(entry.slice(1));
		else targets.push(entry);
	}
	return { targets, exclusions };
}

/** `target` relative to `root` with `/` separators, or undefined unless strictly inside it. */
function relativeInside(root: string, target: string): string | undefined {
	const relative = path.relative(root, target);
	// Across Windows drives `path.relative` returns an absolute path.
	if (relative === "" || path.isAbsolute(relative)) return undefined;
	const posix = relative.split(path.sep).join("/");
	return posix === ".." || posix.startsWith("../") ? undefined : posix;
}

/**
 * The exclusions as the native walk wants them for one search root. A pattern with
 * no `/`, or starting with `**`, matches at any depth and passes through. Any
 * other names one place relative to cwd, so it is anchored to the root with a
 * leading `/`, and dropped when that place lies outside the root.
 */
export function exclusionsForRoot(exclusions: readonly string[], cwd: string, root: string): string[] | undefined {
	const rebased: string[] = [];
	for (const raw of exclusions) {
		const pattern = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
		if (!pattern) continue;
		if (!pattern.includes("/") || pattern.startsWith("**")) {
			rebased.push(pattern);
			continue;
		}
		const relative = relativeInside(root, resolveToCwd(pattern, cwd));
		if (relative !== undefined) rebased.push(`/${relative}`);
	}
	return rebased.length > 0 ? rebased : undefined;
}
