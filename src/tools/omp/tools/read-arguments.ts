/**
 * Range arguments other harnesses' read tools take (`offset`/`limit`,
 * `start_line`/`end_line`, `view_range`, `raw`, …), folded into the inline
 * `path` selector this tool takes. Without it they are ignored without a word
 * and the model reads the wrong lines.
 */
import { expandDelimitedPathEntries } from "./path-utils.ts";
import { isRawSelector, type ParsedSelector, parseSel } from "./read-selector.ts";
import { ToolError } from "./tool-errors.ts";
import { parseReadUrlTarget } from "./url-target.ts";
import { splitPathAndSelPreferringLiteral } from "./win-path-fixes.ts";

const START_KEYS = ["start_line", "startLine", "from"];
const END_KEYS = ["end_line", "endLine", "to"];
const RANGE_KEYS = ["lines", "line_range", "lineRange", "view_range", "viewRange", "range"];
const FOREIGN_KEYS = ["offset", "limit", ...START_KEYS, ...END_KEYS, ...RANGE_KEYS, "raw"];

type RangeSelector = Extract<ParsedSelector, { kind: "lines" | "tail" }>;

function integer(value: unknown): number {
	const number = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof number === "number" && Number.isInteger(number) ? number : Number.NaN;
}

/** `start`..`end`, where a missing or `-1` end means the end of the file. */
function fromBounds(start: unknown, end: unknown): string | undefined {
	const first = start == null ? 1 : integer(start);
	const last = end == null ? -1 : integer(end);
	if (!(first >= 1)) return undefined;
	if (last === -1) return `${first}-`;
	return last >= first ? `${first}-${last}` : undefined;
}

/** `limit` lines from `offset`. 0 is the start under either counting convention; a bare negative is the last N lines. */
function fromWindow(offset: unknown, limit: unknown): string | undefined {
	const first = offset == null || integer(offset) === 0 ? 1 : integer(offset);
	if (limit == null) return first < 0 ? `${first}` : fromBounds(first, null);
	const count = integer(limit);
	return count >= 1 ? fromBounds(first, first + count - 1) : undefined;
}

/** `"20-24"`, `"L20 - L24"`, or `[20, 24]`. */
function fromRange(value: unknown): string | undefined {
	if (typeof value === "string") return value.replace(/\s+|^:/g, "");
	return Array.isArray(value) && value.length === 2 ? fromBounds(value[0], value[1]) : undefined;
}

/** Every range the arguments describe, as selectors; undefined for a malformed one. */
function describedRanges(args: Record<string, unknown>): Array<string | undefined> {
	const first = (keys: readonly string[]) => keys.map(key => args[key]).find(value => value != null);
	const { offset, limit } = args;
	const start = first(START_KEYS);
	const end = first(END_KEYS);
	const ranges = RANGE_KEYS.filter(key => args[key] != null).map(key => fromRange(args[key]));
	if (end !== undefined) ranges.push(fromBounds(start, end));
	else if (start !== undefined) ranges.push(fromWindow(start, limit));
	const limitIsTaken = start !== undefined && end === undefined;
	if (offset != null || (limit != null && !limitIsTaken)) ranges.push(fromWindow(offset, limit));
	return ranges;
}

function parseRange(selector: string | undefined): RangeSelector | undefined {
	try {
		const parsed = parseSel(selector);
		return parsed.kind === "lines" || parsed.kind === "tail" ? parsed : undefined;
	} catch {
		return undefined;
	}
}

/** One spelling per range, so that equal ranges compare equal. */
function rangeText(range: RangeSelector): string {
	const parts = (range.ranges ?? []).map(({ startLine, endLine }) => `${startLine}-${endLine ?? ""}`);
	if (range.kind === "tail") parts.push(`-${range.count}`);
	return parts.join(",");
}

function rawFlag(args: Record<string, unknown>): string {
	return String(args.raw ?? false).trim().toLowerCase();
}

/** The path without its selector, and the selector; undefined when it is one a range cannot join. */
async function splitTarget(target: string, cwd: string): Promise<{ base: string; selector: ParsedSelector } | undefined> {
	const url = parseReadUrlTarget(target);
	if (url) return { base: url.path, selector: url.sel };
	if ((await expandDelimitedPathEntries([target], cwd)).length > 1) return undefined;
	const { path, sel } = await splitPathAndSelPreferringLiteral(target, cwd);
	const selector = parseSel(sel);
	const joinable = selector.kind === "none" ? sel === undefined : selector.kind !== "conflicts" && selector.kind !== "image";
	return joinable ? { base: path, selector } : undefined;
}

/** The selector the arguments and the path's own range agree on, "" without any; undefined when one is malformed or they disagree. */
function agreedRange(args: Record<string, unknown>, own?: ParsedSelector): string | undefined {
	const candidates = describedRanges(args).map(parseRange);
	if (own?.kind === "lines" || own?.kind === "tail") candidates.push(own);
	const ranges = new Set(candidates.map(range => range && rangeText(range)));
	return ranges.size > 1 ? undefined : ranges.size === 0 ? "" : [...ranges][0];
}

/**
 * What a finished call read, for comparing it with another: like
 * {@link foldRangeArguments}, but without looking at the disk again.
 * Undefined without a path or a sensible range.
 */
export function readTargetOf(args: Record<string, unknown>): string | undefined {
	const range = agreedRange(args);
	if (typeof args.path !== "string" || args.path === "" || range === undefined) return undefined;
	return [args.path, rawFlag(args) === "true" ? "raw" : "", range].filter(Boolean).join(":");
}

/**
 * `args.path` with any foreign range argument written into it as a selector.
 * Throws, naming the form to use, when the arguments are malformed, disagree
 * with each other or the path's own selector, or could belong to several paths.
 */
export async function foldRangeArguments(args: Record<string, unknown>, cwd: string): Promise<string> {
	const target = String(args.path ?? "");
	const sent = FOREIGN_KEYS.filter(key => args[key] != null);
	if (sent.length === 0) return target;
	const split = await splitTarget(target, cwd);
	const raw = rawFlag(args);
	const range = agreedRange(args, split?.selector);
	if (!split || range === undefined || (raw !== "true" && raw !== "false")) {
		throw new ToolError(
			`read takes no ${sent.map(key => `\`${key}\``).join(", ")} argument. Put the lines in \`path\` instead: <file>:A-B, or <file>:raw:A-B.`,
		);
	}
	const { base, selector } = split;
	return [base, raw === "true" || isRawSelector(selector) ? "raw" : "", range].filter(Boolean).join(":");
}
