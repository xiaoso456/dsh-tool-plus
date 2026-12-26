import * as fs from "node:fs";
import * as path from "node:path";
import * as natives from "@oh-my-pi/pi-natives";

import { formatGroupedPaths, hasFsCode, isEnoent, untilAborted } from "@oh-my-pi/pi-utils";
import { type TruncationResult, truncateHead } from "../../omp/session/streaming-output.ts";
import type { ToolSession } from "../../omp/sdk.ts";
import { applyListLimit } from "../../omp/tools/list-limit.ts";
import { type OutputMeta } from "../../omp/tools/output-meta.ts";
import { expandDelimitedPathEntries, formatPathNotFound, formatPathRelativeToCwd, normalizePathLikeInput, parseFindPattern, partitionExistingPaths, resolveExplicitFindPatterns, resolveToCwd, toPathList } from "../../omp/tools/path-utils.ts";
import { exclusionsForRoot, splitExclusions } from "./search-exclusions.ts";
import { ToolAbortError, ToolError, throwIfAborted } from "../../omp/tools/tool-errors.ts";
import { toolResult } from "../../omp/tools/tool-result.ts";
import type { AgentToolResult } from "./tool-types.ts";

export interface GlobToolInput {
	/** Glob, file, or directory; several as a semicolon-delimited list. Omitted: the workspace root. */
	path?: string;
	hidden?: boolean;
	gitignore?: boolean;
	limit?: number;
	/** Not in the schema: models pass the glob here, beside `path` or instead of it. */
	pattern?: string;
}

/** Every `glob` argument, plus `pattern`; any other key is refused, not dropped unread. */
const GLOB_ARGUMENTS: ReadonlySet<string> = new Set(["path", "hidden", "gitignore", "limit", "pattern"]);

/** The `;` entries of a path list. */
const entriesOf = (list: string): string[] => list.split(";").map(entry => entry.trim()).filter(entry => entry.length > 0);

/**
 * The `path` a call searches. Models often pass the glob as `pattern` beside a
 * directory `path` (`{path: "src", pattern: "**\/*.ts"}`) or instead of it; each
 * `;` entry of `pattern` is scoped under each `path` entry unless it is absolute
 * or a URL. Execution and the call's header both read this.
 */
export function globSearchPath(args: { readonly path?: unknown; readonly pattern?: unknown }): string | undefined {
	const base = typeof args.path === "string" ? args.path : undefined;
	if (typeof args.pattern !== "string") return base;
	const patterns = entriesOf(args.pattern);
	if (patterns.length === 0) return base ?? "";
	const bases = entriesOf(base ?? "");
	if (bases.length === 0) return patterns.join(";");
	const isExclusion = (entry: string): boolean => entry.startsWith("!");
	const roots = bases.filter(entry => !isExclusion(entry));
	const scoped = new Set<string>();
	for (const dir of roots.length > 0 ? roots : ["."]) {
		// Only exclusions narrow the folder itself.
		if (patterns.every(isExclusion)) scoped.add(dir);
		for (const pattern of patterns) scoped.add(scopePattern(dir, pattern));
	}
	for (const exclusion of bases.filter(isExclusion)) scoped.add(exclusion);
	return [...scoped].join(";");
}

/** `pattern` as it reads from cwd when it was meant inside `dir`. */
function scopePattern(dir: string, pattern: string): string {
	if (pattern.startsWith("!")) {
		const excluded = pattern.slice(1);
		// These match at any depth, wherever the search starts.
		return !excluded.includes("/") || excluded.startsWith("**") ? pattern : `!${scopePattern(dir, excluded)}`;
	}
	const standalone = path.isAbsolute(pattern) || pattern.startsWith("~") || /^[a-z][a-z0-9+.-]*:\/\//i.test(pattern);
	return standalone ? pattern : `${dir.replace(/[\\/]+$/, "")}/${pattern}`;
}

// 上游常量：配置键缺失（或宿主没提供设置）时的兜底，值与上游逐字相同。
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 200;
/**
 * DSH 偏差：绝对硬上限。上限本身做成了配置键（glob.limitMax），这里是它的天花板，
 * 防止手滑写个 1000000 把转录顶爆——2000 条路径大约 3 万 token。
 */
const ABSOLUTE_LIMIT_CEILING = 2000;

/** 从设置里取条数：非数字、非有限、小于 1 一律回落到兜底值。 */
function limitFromSettings(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(ABSOLUTE_LIMIT_CEILING, Math.max(1, Math.floor(value)));
}
const DEFAULT_GLOB_TIMEOUT_MS = 5000;

export interface GlobToolDetails {
	truncation?: TruncationResult;
	resultLimitReached?: number;
	meta?: OutputMeta;
	// Fields for TUI rendering
	scopePath?: string;
	fileCount?: number;
	files?: string[];
	truncated?: boolean;
	error?: string;
	/** Working directory at search time. Used by the renderer to resolve relative
	 * file paths to absolute paths for OSC 8 hyperlinks. */
	cwd?: string;
	/** User-supplied paths whose base directory was missing on disk. The tool
	 * skipped these and continued with the surviving entries; surfaced as a
	 * non-fatal warning in the renderer and in the model-facing text. */
	missingPaths?: string[];
}

interface GlobTarget {
	searchPath: string;
	globPattern: string;
	hasGlob: boolean;
}

export class GlobTool {
	constructor(private readonly session: ToolSession) {}

	async execute(
		params: GlobToolInput,
		signal?: AbortSignal,
	): Promise<AgentToolResult<GlobToolDetails>> {
		const undeclared = Object.keys(params).filter(key => !GLOB_ARGUMENTS.has(key));
		if (undeclared.length > 0) {
			throw new ToolError(`glob has no ${undeclared.map(key => `\`${key}\``).join(", ")} argument; put the glob in \`path\``);
		}
		if (params.pattern !== undefined && typeof params.pattern !== "string") throw new ToolError("`pattern` must be a string glob");
		const { limit, hidden, gitignore } = params;
		const pathInput = globSearchPath(params);

		return untilAborted(signal, async () => {
			const formatScopePath = (targetPath: string): string => formatPathRelativeToCwd(targetPath, this.session.cwd);
			const scopedPaths = toPathList(pathInput);
			const effectivePaths = scopedPaths.length > 0 ? scopedPaths : ["."];
			const patternInputs = await expandDelimitedPathEntries(effectivePaths, this.session.cwd, {
				splitter: parseFindPattern,
			});
			const { targets: searchInputs, exclusions } = await splitExclusions(patternInputs, this.session.cwd);
			const normalizedPatterns = (searchInputs.length > 0 ? searchInputs : ["."]).map(input => normalizePathLikeInput(input).replace(/\\/g, "/"));
			if (normalizedPatterns.some(pattern => /^\/+$/.test(pattern))) {
				throw new ToolError("Searching from root directory '/' is not allowed");
			}
			if (normalizedPatterns.some(pattern => pattern.length === 0)) {
				throw new ToolError("`path` must contain non-empty globs or paths");
			}

			// Tolerate missing entries in a multi-path call: skip ones whose base
			// directory is gone, and only error if every entry is missing. Single
			// missing path keeps the original ENOENT semantics — the user explicitly
			// asked about that one path, so silent empty results would be misleading.
			let missingPaths: string[] = [];
			let effectivePatterns = normalizedPatterns;
			if (normalizedPatterns.length > 1) {
				const partition = await partitionExistingPaths(normalizedPatterns, this.session.cwd, parseFindPattern);
				if (partition.valid.length === 0) {
					throw new ToolError(formatPathNotFound(partition.missing.map(input => ({ input })), this.session.cwd));
				}
				effectivePatterns = partition.valid;
				missingPaths = partition.missing;
			}

			const multiPattern = await resolveExplicitFindPatterns(effectivePatterns, this.session.cwd);
			const isSingle = !multiPattern;
			const targets: GlobTarget[] = multiPattern
				? multiPattern.targets.map(target => ({
						searchPath: resolveToCwd(target.basePath, this.session.cwd),
						globPattern: target.globPattern,
						hasGlob: target.hasGlob,
					}))
				: [
						(() => {
							const parsed = parseFindPattern(effectivePatterns[0] ?? ".");
							return {
								searchPath: resolveToCwd(parsed.basePath, this.session.cwd),
								globPattern: parsed.globPattern,
								hasGlob: parsed.hasGlob,
							};
						})(),
					];
			const scopePath = multiPattern?.scopePath ?? formatScopePath(targets[0].searchPath);

			for (const target of targets) {
				if (target.searchPath === "/") {
					throw new ToolError("Searching from root directory '/' is not allowed");
				}
			}

			// DSH 偏差：两个条数上限做成配置键（glob.limitMax / glob.limitDefault），
			// 默认值与上游常量相同，不配就是上游行为。默认值再被上限夹一次：用户把上限调小、
			// 却忘了改默认值时，不该出现"每次都按默认值请求、每次都被夹"的隐性浪费。
			const configuredMax = limitFromSettings(this.session.settings.get("glob.limitMax"), MAX_LIMIT);
			const configuredDefault = Math.min(
				limitFromSettings(this.session.settings.get("glob.limitDefault"), DEFAULT_LIMIT),
				configuredMax,
			);
			const requestedLimit = limit ?? configuredDefault;
			if (!Number.isFinite(requestedLimit) || requestedLimit <= 0) {
				throw new ToolError("Limit must be a positive number");
			}
			const effectiveLimit = Math.min(configuredMax, Math.max(1, Math.floor(requestedLimit)));
			// 上游 v18.12.6 的 clampNotice（#13263）：超过上限的 limit 会被静默夹取，
			// 不说明的话 `limit=1000` 看起来就像"最多只有这么多"。措辞与上游一字不差，
			// 只是把常量换成了生效的上限（配置过的那个值）。
			const clampNotice =
				requestedLimit > configuredMax
					? `Requested limit ${requestedLimit} clamped to the max of ${configuredMax}`
					: undefined;
			const includeHidden = hidden ?? true;
			const useGitignore = gitignore ?? true;
			const timeoutMs = DEFAULT_GLOB_TIMEOUT_MS;
			const timeoutSignal = AbortSignal.timeout(timeoutMs);
			const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
			const formatMatchPath = (matchPath: string, base: string, fileType?: natives.FileType): string => {
				const hadTrailingSlash = matchPath.endsWith("/") || matchPath.endsWith("\\");
				const absolutePath = path.isAbsolute(matchPath) ? matchPath : path.resolve(base, matchPath);
				return formatPathRelativeToCwd(absolutePath, this.session.cwd, {
					trailingSlash: fileType === natives.FileType.Dir || hadTrailingSlash,
				});
			};

			const missingPathsNote =
				missingPaths.length > 0 ? `Skipped missing paths: ${missingPaths.join(", ")}` : undefined;

			const buildResult = (
				files: string[],
				opts?: { notice?: string; forceTruncated?: boolean; timedOut?: boolean },
			): AgentToolResult<GlobToolDetails> => {
				const notice = opts?.notice;
				const forceTruncated = opts?.forceTruncated ?? false;
				if (files.length === 0) {
					const details: GlobToolDetails = {
						scopePath,
						fileCount: 0,
						files: [],
						truncated: forceTruncated,
						cwd: this.session.cwd,
						missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
					};
					// A timed-out empty result is an incomplete scan, not a verified
					// absence — never emit the definitive "No files found" claim next
					// to a timeout notice (the two statements contradict each other).
					const parts = opts?.timedOut ? [] : ["No files found matching pattern"];
					if (notice) parts.push(notice);
					if (missingPathsNote) parts.push(missingPathsNote);
					// Zero results is useless regardless of notices: the follow-up
					// call has already corrected course by the time compaction runs.
					return toolResult(details).text(parts.join("\n")).done();
				}

				const listLimit = applyListLimit(files, { limit: effectiveLimit });
				const limited = listLimit.items;
				const limitMeta = listLimit.meta;
				const baseOutput = formatGroupedPaths(limited);
				const trailingNotes: string[] = [];
				if (notice) trailingNotes.push(notice);
				if (clampNotice) trailingNotes.push(clampNotice);
				if (missingPathsNote) trailingNotes.push(missingPathsNote);
				const rawOutput = trailingNotes.length > 0 ? `${baseOutput}\n\n${trailingNotes.join("\n")}` : baseOutput;
				const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });

				const details: GlobToolDetails = {
					scopePath,
					fileCount: limited.length,
					files: limited,
					truncated: Boolean(forceTruncated || limitMeta.resultLimit || truncation.truncated),
					resultLimitReached: limitMeta.resultLimit?.reached,
					truncation: truncation.truncated ? truncation : undefined,
					cwd: this.session.cwd,
					missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
				};

				const resultBuilder = toolResult(details)
					.text(truncation.content)
					.limits({ resultLimit: limitMeta.resultLimit?.reached });
				if (truncation.truncated) {
					resultBuilder.truncation(truncation, { direction: "head" });
				}

				return resultBuilder.done();
			};

			// Walk each user path as its own root and run the globs concurrently.
			// Collapsing multiple paths to a shared base would force the walker to
			// traverse and stat every unrelated sibling under that ancestor; per-path
			// roots keep each scan bounded to exactly what the user asked for.
			// Matches seen so far, so a timed-out scan can still return them.
			const streamed = new Map<string, number>();
			const makeOnMatch =
				(base: string) =>
				(err: Error | null, match: natives.GlobMatch | null): void => {
					if (err || combinedSignal.aborted || !match?.path) return;
					const relativePath = formatMatchPath(match.path, base, match.fileType);
					if (!streamed.has(relativePath)) streamed.set(relativePath, match.mtime ?? 0);
				};

			let timedOut = false;
			const runTarget = async (target: GlobTarget): Promise<Array<{ path: string; mtime: number }>> => {
				throwIfAborted(signal);
				let stat: fs.Stats;
				try {
					stat = await fs.promises.stat(target.searchPath);
				} catch (err) {
					// ENAMETOOLONG can never name a real target; surface a clean
					// "Path not found" instead of leaking the raw errno (issue #7597).
					if (isEnoent(err) || hasFsCode(err, "ENAMETOOLONG")) {
						if (isSingle) throw new ToolError(formatPathNotFound([{ input: scopePath, requested: effectivePatterns[0] }], this.session.cwd));
						return [];
					}
					throw err;
				}
				if (!target.hasGlob && stat.isFile()) {
					return [{ path: formatScopePath(target.searchPath), mtime: stat.mtimeMs }];
				}
				if (!stat.isDirectory()) {
					if (isSingle) throw new ToolError(`Path is not a directory: ${target.searchPath}`);
					return [];
				}
				try {
					const result = await untilAborted(combinedSignal, () =>
						natives.glob(
							{
								pattern: target.globPattern,
								path: target.searchPath,
								hidden: includeHidden,
								maxResults: effectiveLimit,
								sortByMtime: true,
								gitignore: useGitignore,
								exclude: exclusionsForRoot(exclusions, this.session.cwd, target.searchPath),
								// parseFindPattern explicitly prepends "**/" when the user's
								// pattern begins with a glob (so `*.ts` becomes `**/*.ts`).
								// Anything that arrives here without "**/" was scoped to a
								// single directory by the user (e.g. `dir/*`); disable the
								// native auto-recursion so `dir/*` does not silently match
								// `dir/sub/nested.ts`.
								recursive: false,
								signal: combinedSignal,
							},
							makeOnMatch(target.searchPath),
						),
					);
					throwIfAborted(signal);
					const out: Array<{ path: string; mtime: number }> = [];
					for (const match of result.matches) {
						if (!match.path) continue;
						out.push({
							path: formatMatchPath(match.path, target.searchPath, match.fileType),
							mtime: match.mtime ?? 0,
						});
					}
					return out;
				} catch (error) {
					if (error instanceof Error && error.name === "AbortError") {
						if (timeoutSignal.aborted && !signal?.aborted) {
							timedOut = true;
							return [];
						}
						throw new ToolAbortError();
					}
					throw error;
				}
			};

			const perTarget = await Promise.all(targets.map(runTarget));

			if (timedOut) {
				// Drain the partial matches accumulated during streaming and return them
				// instead of throwing — empty results after a multi-second wait force the
				// caller to retry blind, which is the worst possible outcome.
				const sortedPaths = [...streamed].sort(([, a], [, b]) => b - a).map(([entry]) => entry);
				const seconds = timeoutMs % 1000 === 0 ? `${timeoutMs / 1000}` : (timeoutMs / 1000).toFixed(1);
				// Walk cost tracks directory-tree size, not pattern specificity: a
				// mtime-ranked scan cannot early-exit, so a "narrow" pattern over a
				// huge tree still times out. Say so instead of implying the pattern
				// was too broad.
				const notice =
					sortedPaths.length > 0
						? `glob timed out after ${seconds}s; returning ${sortedPaths.length} partial matches — results are incomplete, scope to a deeper directory instead of retrying blindly`
						: `Glob timed out after ${seconds}s before finding any matches — the scan is incomplete, NOT proof of absence. The walk is bounded by directory size, not pattern width; scope the search to a deeper directory (e.g. \`sub/dir/*.ext\` instead of \`*.ext\` at a huge root).`;
				return buildResult(sortedPaths, { notice, forceTruncated: true, timedOut: true });
			}

			// Merge per-target results: native glob already ranks each target's own
			// matches by mtime and caps them at the limit, so a global mtime re-sort
			// plus dedup yields the correct top-N across all roots.
			const seen = new Set<string>();
			const merged: Array<{ path: string; mtime: number }> = [];
			for (const group of perTarget) {
				for (const entry of group) {
					if (seen.has(entry.path)) continue;
					seen.add(entry.path);
					merged.push(entry);
				}
			}
			merged.sort((a, b) => b.mtime - a.mtime);
			return buildResult(merged.map(entry => entry.path));
		});
	}
}
