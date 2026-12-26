import { type ArchiveReader, type ExtractedArchiveFile, openArchive, parseArchivePathCandidates } from "@oh-my-pi/pi-utils/ar";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { type GrepMatch, GrepOutputMode, type GrepResult, grep } from "@oh-my-pi/pi-natives";
import { sanitizeText, untilAborted } from "@oh-my-pi/pi-utils";
import { formatHashlineHeader } from "../edit/hashline-format.ts";
import { recordFileSnapshot, recordSeenLinesFromBody } from "../../omp/edit/file-snapshot-store.ts";
import { DEFAULT_MAX_COLUMN, type TruncationResult, truncateHead } from "../../omp/session/streaming-output.ts";
import { resolveFileDisplayMode } from "../../omp/utils/file-display-mode.ts";
import type { ToolSession } from "../../omp/sdk.ts";
import { materializeUrlTarget } from "./fetch";
import { isRawSelector } from "../../omp/tools/read-selector.ts";
import { createFileRecorder, formatResultPath } from "./file-recorder";
import { exclusionsForRoot, splitExclusions } from "./search-exclusions.ts";
import { formatGroupedFiles } from "../../omp/tools/grouped-file-output.ts";
import { formatMatchLine } from "./match-line-format";
import type { OutputMeta } from "../../omp/tools/output-meta.ts";
import {
	expandDelimitedPathEntries,
	formatPathNotFound,
	formatPathRelativeToCwd,
	hasGlobPathChars,
	isLineInRanges,
	type LineRange,
	parseLineRanges,
	resolveReadPath,
	resolveToolSearchScope,
	splitPathAndSel,
	toPathList,
} from "../../omp/tools/path-utils.ts";
import { splitPathAndSelPreferringLiteral } from "./win-path-fixes.ts";
import { matchAbsolutePath } from "./match-path.ts";
import { formatCodeFrameLine } from "../../omp/tools/render-utils.ts";
import { ToolError } from "../../omp/tools/tool-errors.ts";
import { toolResult } from "../../omp/tools/tool-result.ts";
import type { AgentToolResult } from "./tool-types.ts";

export interface GrepToolInput {
	pattern: string;
	/** File, directory, glob, URL, or `<file>:<lines>`; several as a semicolon-delimited list. Omitted: the workspace root. */
	path?: string;
	case?: boolean;
	gitignore?: boolean;
	/** Files to skip before collecting results — pages past the file limit. */
	skip?: number | null;
}

/** Maximum number of distinct files surfaced in a single response. The
 * agent paginates further pages via `skip`. */
export const DEFAULT_FILE_LIMIT = 20;
/** Per-file match cap for multi-file searches — keeps a single hot file
 * from crowding out diverse hits. Applied in JS after grep returns. */
export const MULTI_FILE_PER_FILE_MATCHES = 20;
/** Per-file match cap for single-file searches — there's no diversity
 * concern when the scope is one file. */
export const SINGLE_FILE_MATCHES = 200;
/** Hard safety ceiling on how many matches we fetch from native grep
 * before JS-side grouping. Sized to comfortably cover the file window
 * (DEFAULT_FILE_LIMIT files × MULTI_FILE_PER_FILE_MATCHES matches) plus
 * pagination headroom so the caller can see total file count. */
const INTERNAL_TOTAL_CAP = 2000;
/** Size budget mirroring native grep's per-file window (4 MiB). Current
 * pi-natives scans an explicitly targeted file in full, but oversized files
 * met during a recursive walk are still searched only through a leading
 * window; virtual-resource chunking and range-fetch caps keep using this
 * value as a conservative bound. */
const NATIVE_GREP_MAX_FILE_BYTES = 4 * 1024 * 1024;
/** Wall-clock budget for a single native grep invocation. Without it, an
 * aborted or runaway search (huge tree, network mount) keeps burning CPU on
 * the native thread pool after the JS promise is abandoned. */
const SEARCH_GREP_TIMEOUT_MS = 30_000;
/** Budget for checking whether gitignored files would match a search that found nothing. */
const GITIGNORE_PROBE_TIMEOUT_MS = 5_000;
/** Names listed in a note before the rest become a count. */
const NOTE_FILE_LIMIT = 5;

/**
 * Parsed `paths` entry — a path (possibly archive-shaped) plus an optional
 * line-range selector peeled off the trailing `:N-M` (or `:N+K`, `:N,M`, …)
 * chunk via {@link splitPathAndSel}.
 */
interface GrepPathSpec {
	original: string;
	clean: string;
	literalFilesystemMatch?: boolean;
	ranges?: [LineRange, ...LineRange[]];
}

async function parsePathSpecs(rawEntries: readonly string[], cwd: string): Promise<GrepPathSpec[]> {
	const specs: GrepPathSpec[] = [];
	for (const entry of rawEntries) {
		// Prefer a literal filesystem match when one exists — a real file named
		// `test:1-2` outranks the `:1-2` selector interpretation (issue #4618).
		const strictSplit = splitPathAndSel(entry);
		const split = await splitPathAndSelPreferringLiteral(entry, cwd);
		const literalFilesystemMatch = strictSplit.sel !== undefined && split.sel === undefined;
		let clean = literalFilesystemMatch ? resolveReadPath(entry, cwd) : entry;
		let ranges: [LineRange, ...LineRange[]] | undefined;
		if (!literalFilesystemMatch && split.sel) {
			const parsed = parseLineRanges(split.sel);
			if (!parsed) {
				throw new ToolError(
					`path entry "${entry}" — only line-range selectors like ":50-100" are supported (no ":raw"/":conflicts"; the ":-N" tail is read-only)`,
				);
			}
			if (hasGlobPathChars(split.path)) {
				throw new ToolError(`Line-range selector requires a single file, not a glob: ${entry}`);
			}
			clean = split.path;
			ranges = parsed;
		}
		specs.push({
			original: entry,
			clean,
			literalFilesystemMatch,
			ranges,
		});
	}
	return specs;
}

function mergeRangesInto(map: Map<string, LineRange[]>, absKey: string, ranges: readonly LineRange[]): void {
	// Concat-without-merge is correct: `isLineInRanges` scans linearly, so
	// duplicates/overlaps only cost a few extra comparisons per match.
	const existing = map.get(absKey);
	if (existing) {
		existing.push(...ranges);
	} else {
		map.set(absKey, [...ranges]);
	}
}

/**
 * Pre-resolve any `paths` entries that point at a member inside an archive
 * (e.g. `bundle.zip:src/foo.ts`, `release.tar.gz:notes.md`). Native grep
 * cannot read archive members, so we materialize each text member to a
 * temp scratch file and substitute that path into the search inputs. After
 * grep returns, callers remap `match.path` back to the original
 * `archive:member` selector so it round-trips through the `read` tool.
 *
 * Returns the rewritten paths array (same length/order as input), a map
 * from absolute scratch path → original selector, a list of entries we
 * could not materialize (binary member, missing archive, etc.), and a
 * cleanup hook the caller MUST invoke in a `finally`.
 */
async function resolveArchiveSearchPaths(
	pathSpecs: readonly GrepPathSpec[],
	cwd: string,
): Promise<{
	resolvedPaths: string[];
	displayMap: Map<string, string>;
	displaySet: Set<string>;
	unreadable: string[];
	cleanup: () => Promise<void>;
}> {
	const resolvedPaths = pathSpecs.map(spec => spec.clean);
	const displayMap = new Map<string, string>();
	const displaySet = new Set<string>();
	const unreadable: string[] = [];
	let tempDir: string | undefined;
	const archiveCache = new Map<string, ArchiveReader>();

	for (let idx = 0; idx < pathSpecs.length; idx++) {
		const spec = pathSpecs[idx];
		if (!spec || spec.literalFilesystemMatch) continue;
		const entry = spec.clean;
		const candidates = parseArchivePathCandidates(entry);
		const member = candidates.find(c => c.subPath !== "" && c.archivePath !== entry);
		if (!member) continue;

		const archiveAbs = resolveReadPath(member.archivePath, cwd);
		let archive = archiveCache.get(archiveAbs);
		if (!archive) {
			try {
				archive = await openArchive(archiveAbs);
			} catch (err) {
				unreadable.push(`${entry} (cannot open archive: ${(err as Error).message})`);
				continue;
			}
			archiveCache.set(archiveAbs, archive);
		}

		let extracted: ExtractedArchiveFile;
		try {
			extracted = await archive.readFile(member.subPath);
		} catch (err) {
			unreadable.push(`${entry} (${(err as Error).message})`);
			continue;
		}
		// UTF-8 only — binary members would just produce noise through ripgrep.
		if (extracted.bytes.some(byte => byte === 0)) {
			unreadable.push(`${entry} (binary archive entry)`);
			continue;
		}
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(extracted.bytes);
		} catch {
			unreadable.push(`${entry} (non-UTF-8 archive entry)`);
			continue;
		}

		if (!tempDir) {
			tempDir = await mkdtemp(path.join(tmpdir(), "omp-search-archive-"));
		}
		// Per-entry filename keeps the scratch path unique even when two selectors
		// resolve to members with the same basename.
		const safeBase = path.basename(member.subPath).replace(/[^\w.-]+/g, "_") || "entry";
		const tempPath = path.join(tempDir, `${idx}-${safeBase}`);
		await writeFile(tempPath, text);
		resolvedPaths[idx] = tempPath;
		displayMap.set(tempPath, entry);
		displaySet.add(entry);
	}

	const cleanup = async () => {
		if (tempDir) {
			await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		}
	};
	return { resolvedPaths, displayMap, displaySet, unreadable, cleanup };
}

function isImmutableSourcePath(filePath: string, immutableSourcePaths: ReadonlySet<string>): boolean {
	for (const immutablePath of immutableSourcePaths) {
		if (filePath === immutablePath || filePath.startsWith(`${immutablePath}${path.sep}`)) {
			return true;
		}
	}
	return false;
}

/**
 * Per-file native fetch budget that guarantees the JS range filter can still
 * surface `perFileKeep` in-range hits. Matches arrive one entry per matched
 * line in line order, so a bounded range's hits all sit within the first
 * `endLine` entries, and an open-ended range starting at S is preceded by at
 * most S-1 out-of-range entries — S-1+perFileKeep entries cover the kept
 * window or exhaust the file. Clamped to the native file-size ceiling (a
 * ≤4 MiB file cannot have more matched lines than bytes), which also keeps
 * the scaled global budget inside the native layer's u32 bounds.
 */
function lineRangeFetchCap(pathSpecs: readonly GrepPathSpec[], perFileKeep: number): number {
	let cap = 0;
	for (const spec of pathSpecs) {
		if (!spec.ranges) continue;
		for (const range of spec.ranges) {
			cap = Math.max(cap, range.endLine ?? range.startLine - 1 + perFileKeep);
		}
	}
	return Math.min(cap, NATIVE_GREP_MAX_FILE_BYTES);
}

export interface GrepToolDetails {
	truncation?: TruncationResult;
	fileLimitReached?: number;
	perFileLimitReached?: number;
	linesTruncated?: boolean;
	meta?: OutputMeta;
	scopePath?: string;
	matchCount?: number;
	fileCount?: number;
	files?: string[];
	fileMatches?: Array<{ path: string; count: number }>;
	truncated?: boolean;
	error?: string;
	/** Pre-formatted text for the user-visible TUI render. Mirrors the model-facing
	 * `result.text` lines but uses a `│` gutter and `*` to mark match lines (vs space for
	 * context). The TUI uses this directly so it never parses model-facing hashline anchors. */
	displayContent?: string;
	/** Absolute base directory used during search. Used by the renderer to resolve
	 * display-relative paths to absolute paths for OSC 8 hyperlinks. */
	searchPath?: string;
	/** Session cwd at search time. The renderer resolves the display-relative
	 * (cwd-relative) header/match paths against this for OSC 8 hyperlinks;
	 * `searchPath` is the scope label target, not the display-path base. */
	cwd?: string;
	/** User-supplied paths whose base directory was missing on disk. The tool
	 * skipped these and continued with the surviving entries; surfaced as a
	 * non-fatal warning in the renderer and in the model-facing text. */
	missingPaths?: string[];
}

function formatCappedFiles(paths: readonly string[]): string {
	const rest = paths.length - NOTE_FILE_LIMIT;
	const shown = paths.slice(0, NOTE_FILE_LIMIT).join(", ");
	return rest > 0 ? `${shown} and ${rest} more` : shown;
}

export class GrepTool {
	constructor(private readonly session: ToolSession) {}

	async execute(
		params: GrepToolInput,
		signal?: AbortSignal,
	): Promise<AgentToolResult<GrepToolDetails>> {
		const { pattern, path: rawPath, case: caseSensitive, gitignore, skip } = params;

		return untilAborted(signal, async () => {
			// Preserve the pattern verbatim — leading/trailing whitespace is
			// meaningful in regexes (indentation anchors, trailing-space matches).
			if (!pattern.trim()) {
				throw new ToolError("Pattern must not be empty");
			}
			const normalizedPattern = pattern;

			const normalizedSkip =
				skip === undefined || skip === null ? 0 : Number.isFinite(skip) ? Math.floor(skip) : Number.NaN;
			if (normalizedSkip < 0 || !Number.isFinite(normalizedSkip)) {
				throw new ToolError("Skip must be a non-negative number");
			}
			const scopedPaths = toPathList(rawPath);
			const effectivePaths = scopedPaths.length > 0 ? scopedPaths : ["."];
			const entries = await expandDelimitedPathEntries(effectivePaths, this.session.cwd);
			const { targets: searchEntries, exclusions } = await splitExclusions(entries, this.session.cwd);
			const pathSpecs = await parsePathSpecs(searchEntries.length > 0 ? searchEntries : ["."], this.session.cwd);
			const materializedExternalPaths = new Map<string, string>();
			const materializeExternalUrlForSearch = async (rawPath: string) => {
				const sourcePath = await materializeUrlTarget(this.session, rawPath, signal);
				if (!sourcePath) return undefined;
				materializedExternalPaths.set(rawPath, sourcePath);
				return { sourcePath, immutable: true };
			};
			const {
				resolvedPaths,
				displayMap: archiveDisplayMap,
				displaySet: archiveDisplaySet,
				unreadable: archiveUnreadable,
				cleanup: cleanupArchiveScratch,
			} = await resolveArchiveSearchPaths(pathSpecs, this.session.cwd);
			try {
				const rangesByAbsPath = new Map<string, LineRange[]>();

				if (archiveUnreadable.length > 0 && resolvedPaths.length === archiveUnreadable.length) {
					// All inputs were archive selectors we couldn't materialize; surface the
					// reason instead of a downstream "path not found" from the scope resolver.
					throw new ToolError(
						`Cannot search archive member(s): ${archiveUnreadable.join(", ")}. ` +
							`Read the member with \`read <archive>:<member>\` and inspect the returned text, ` +
							`or pass a UTF-8 text member.`,
					);
				}
				const normalizedContextBefore = this.session.settings.get("grep.contextBefore");
				const normalizedContextAfter = this.session.settings.get("grep.contextAfter");
				const ignoreCase = !(caseSensitive ?? true);
				const useGitignore = gitignore ?? true;
				const patternHasNewline = normalizedPattern.includes("\n") || normalizedPattern.includes("\\n");
				const effectiveMultiline = patternHasNewline;

				const scope = await resolveToolSearchScope({
					rawPaths: resolvedPaths,
					cwd: this.session.cwd,
					action: "search",
					trackImmutableSources: true,
					surfaceExactFilePaths: true,
					fanOutFileTargets: true,
					multipathStatHint: " (`path` list entries must each exist relative to cwd)",
					resolveExternalUrl: materializeExternalUrlForSearch,
				});
				const { searchPath, isDirectory, multiTargets, exactFilePaths, missingPaths, globFilter, bareGlob, immutableSourcePaths } =
					scope;
				// Build the per-file line-range filter after URL materialization has run:
				// archive entries are keyed by scratch path, URL entries by read-cache
				// content path, and ordinary files by their resolved filesystem path.
				for (let idx = 0; idx < pathSpecs.length; idx++) {
					const spec = pathSpecs[idx];
					if (!spec.ranges) continue;
					const resolved = resolvedPaths[idx];
					if (!resolved) continue;
					const materializedExternalPath = materializedExternalPaths.get(spec.clean);
					if (materializedExternalPath) {
						mergeRangesInto(rangesByAbsPath, path.resolve(materializedExternalPath), spec.ranges);
						continue;
					}
					if (resolved === spec.clean && !archiveDisplayMap.has(resolved)) {
						// Non-archive entry; ensure the cleaned path resolves to a regular file.
						const absKey = path.resolve(resolveReadPath(resolved, this.session.cwd));
						const stats = await stat(absKey).catch(() => null);
						if (!stats) {
							throw new ToolError(`Path not found for line-range selector: ${spec.original}`);
						}
						if (!stats.isFile()) {
							throw new ToolError(
								`Line-range selector requires a single file: ${spec.original} is a directory`,
							);
						}
						mergeRangesInto(rangesByAbsPath, absKey, spec.ranges);
					} else {
						mergeRangesInto(rangesByAbsPath, path.resolve(resolved), spec.ranges);
					}
				}
				// When the only input was an archive selector, surface that selector instead
				// of the temp scratch path the resolver substituted in.
				const scopePath =
					resolvedPaths.length === 1 ? (archiveDisplayMap.get(searchPath) ?? scope.scopePath) : scope.scopePath;
				if (missingPaths.length > 0 && missingPaths.length === resolvedPaths.length) {
					const archiveHint =
						archiveUnreadable.length > 0
							? ` (archive members were not searchable: ${archiveUnreadable.join(", ")})`
							: "";
					throw new ToolError(
						`${formatPathNotFound(missingPaths.map(input => ({ input })), this.session.cwd)}; list each target in the semicolon-delimited \`path\`${archiveHint}`,
					);
				}
				const baseDisplayMode = resolveFileDisplayMode(this.session);

				const isMultiScope = isDirectory || Boolean(exactFilePaths) || Boolean(multiTargets);
				const perFileMatchCap = isMultiScope ? MULTI_FILE_PER_FILE_MATCHES : SINGLE_FILE_MATCHES;
				// Range filtering happens in JS after the native fetch, so out-of-range
				// matches consume fetch budget. Widen the per-file budget just enough
				// that filtering can still yield `perFileMatchCap` in-range hits, and
				// scale the global safety ceiling by the same amplification so ranged
				// searches keep the baseline file coverage while staying finite.
				const hasLineRangeFilters = pathSpecs.some(spec => spec.ranges);
				const nativeMaxCountPerFile = hasLineRangeFilters
					? Math.max(perFileMatchCap + 1, lineRangeFetchCap(pathSpecs, perFileMatchCap + 1))
					: perFileMatchCap + 1;
				const nativeMaxCount = hasLineRangeFilters
					? Math.ceil(INTERNAL_TOTAL_CAP / (perFileMatchCap + 1)) * nativeMaxCountPerFile
					: INTERNAL_TOTAL_CAP;

				// What the search asks of every root it walks.
				const query = {
					pattern: normalizedPattern,
					ignoreCase,
					multiline: effectiveMultiline,
					hidden: true,
					signal,
				};
				const contentQuery = {
					...query,
					gitignore: useGitignore,
					maxCount: nativeMaxCount,
					maxCountPerFile: nativeMaxCountPerFile,
					contextBefore: normalizedContextBefore,
					contextAfter: normalizedContextAfter,
					maxColumns: DEFAULT_MAX_COLUMN,
					mode: GrepOutputMode.Content,
					timeoutMs: SEARCH_GREP_TIMEOUT_MS,
				};

				let result: GrepResult = {
					matches: [],
					totalMatches: 0,
					filesWithMatches: 0,
					filesSearched: 0,
					limitReached: false,
				};
				let skippedOversizedCount = 0;
				/** Absolute paths native skipped as binary although their content matches. */
				const binaryMatches: string[] = [];
				try {
					if (exactFilePaths || multiTargets) {
						const matches: GrepMatch[] = [];
						const seenMatchKeys = new Set<string>();
						let limitReached = false;
						let totalMatches = 0;
						let filesSearched = 0;
						let literalFallback: string | undefined;
						const targets = exactFilePaths
							? exactFilePaths.map(filePath => ({
									basePath: filePath,
									glob: undefined,
									bareGlob: false,
								}))
							: (multiTargets ?? []);
						for (const target of targets) {
							const targetResult = await grep({
								...contentQuery,
								path: target.basePath,
								glob: target.glob,
								recursive: target.bareGlob,
								exclude: exclusionsForRoot(exclusions, this.session.cwd, target.basePath),
							});
							literalFallback ??= targetResult.literalFallback;
							skippedOversizedCount += targetResult.skippedOversized ?? 0;
							for (const file of targetResult.binaryMatches ?? []) binaryMatches.push(matchAbsolutePath(file, target.basePath));
							limitReached = limitReached || Boolean(targetResult.limitReached);
							totalMatches += targetResult.totalMatches;
							filesSearched += targetResult.filesSearched;
							for (const match of targetResult.matches) {
								const absolute = path.resolve(target.basePath, match.path);
								// Overlapping targets (a directory plus a file nested
								// inside it) surface the same physical line twice;
								// keep the first occurrence.
								const matchKey = `${absolute}\0${match.lineNumber}`;
								if (seenMatchKeys.has(matchKey)) {
									totalMatches = Math.max(0, totalMatches - 1);
									continue;
								}
								seenMatchKeys.add(matchKey);
								const rebased = path.relative(searchPath, absolute).replace(/\\/g, "/");
								matches.push({ ...match, path: rebased });
							}
						}
						result = {
							matches,
							totalMatches: exactFilePaths ? matches.length : totalMatches,
							filesWithMatches: new Set(matches.map(match => match.path)).size,
							filesSearched: exactFilePaths ? exactFilePaths.length : filesSearched,
							limitReached,
							literalFallback,
						};
					} else {
						result = await grep({
							...contentQuery,
							path: searchPath,
							glob: globFilter,
							// `*.ts` matches at any depth; `dir/*.ts` only `dir`'s direct
							// children. Without this the native default (`recursive: true`)
							// widened an anchored glob over subdirectories too.
							recursive: bareGlob,
							exclude: exclusionsForRoot(exclusions, this.session.cwd, searchPath),
						});
						skippedOversizedCount = result.skippedOversized ?? 0;
						for (const file of result.binaryMatches ?? []) binaryMatches.push(matchAbsolutePath(file, searchPath));
					}
				} catch (err) {
					if (err instanceof Error && /^regex(?: parse)? error/i.test(err.message)) {
						throw new ToolError(err.message.replace(/^regex(?: parse)? error:?\s*/i, "Invalid regex: "));
					}
					if (err instanceof Error && err.message.includes("Aborted: Timeout")) {
						throw new ToolError(
							`Grep timed out after ${SEARCH_GREP_TIMEOUT_MS / 1000}s; narrow paths or pattern, or scope with \`glob\` first`,
						);
					}
					throw err;
				}
				if (rangesByAbsPath.size > 0) {
					const filteredMatches: GrepMatch[] = [];
					for (const match of result.matches) {
						const abs = matchAbsolutePath(match.path, searchPath);
						const ranges = rangesByAbsPath.get(abs);
						if (!ranges) {
							// Path has no line-range constraint (e.g. a peer entry without `:N-M`).
							filteredMatches.push(match);
							continue;
						}
						if (!isLineInRanges(match.lineNumber, ranges)) continue;
						// Drop context lines that fall outside the allowed ranges; they would
						// otherwise leak content the caller explicitly excluded.
						const trimBefore = match.contextBefore?.filter(c => isLineInRanges(c.lineNumber, ranges));
						const trimAfter = match.contextAfter?.filter(c => isLineInRanges(c.lineNumber, ranges));
						filteredMatches.push({
							...match,
							contextBefore: trimBefore && trimBefore.length > 0 ? trimBefore : undefined,
							contextAfter: trimAfter && trimAfter.length > 0 ? trimAfter : undefined,
						});
					}
					result = {
						...result,
						matches: filteredMatches,
						totalMatches: filteredMatches.length,
						filesWithMatches: new Set(filteredMatches.map(match => match.path)).size,
					};
				}
				if (archiveDisplayMap.size > 0) {
					for (const match of result.matches) {
						const abs = matchAbsolutePath(match.path, searchPath);
						const display = archiveDisplayMap.get(abs);
						if (display) match.path = display;
					}
				}

				const formatPath = (filePath: string): string =>
					archiveDisplaySet.has(filePath)
						? filePath
						: formatResultPath(filePath, isDirectory, searchPath, this.session.cwd);

				// Group matches by file in encounter order. Detect per-file overflow
				// BEFORE truncation so the renderer can surface that a hot file was
				// trimmed for diversity.
				const fileOrder: string[] = [];
				const matchesByPath = new Map<string, GrepMatch[]>();
				for (const match of result.matches) {
					if (!matchesByPath.has(match.path)) {
						fileOrder.push(match.path);
						matchesByPath.set(match.path, []);
					}
					matchesByPath.get(match.path)!.push(match);
				}
				let perFileLimitReached = false;
				for (const file of fileOrder) {
					const list = matchesByPath.get(file)!;
					if (list.length > perFileMatchCap) {
						perFileLimitReached = true;
						list.length = perFileMatchCap;
					}
				}
				const totalFiles = fileOrder.length;
				// When native grep stopped at its internal cap, files past the cap were
				// never surfaced — the file total is only a lower bound.
				const totalFilesLabel = result.limitReached ? `${totalFiles}+` : `${totalFiles}`;
				// Single-file scopes can't paginate — there is one file by definition.
				const canPaginate = isMultiScope;
				const skipFiles = canPaginate ? Math.min(normalizedSkip, totalFiles) : 0;
				const windowFiles = canPaginate ? fileOrder.slice(skipFiles, skipFiles + DEFAULT_FILE_LIMIT) : fileOrder;
				const fileLimitReached = canPaginate && totalFiles > skipFiles + DEFAULT_FILE_LIMIT;
				const selectedMatches: GrepMatch[] = [];
				if (windowFiles.length > 0) {
					const lists = windowFiles.map(file => matchesByPath.get(file) ?? []);
					const cursors = new Array<number>(lists.length).fill(0);
					let anyAdded = true;
					while (anyAdded) {
						anyAdded = false;
						for (let i = 0; i < lists.length; i++) {
							if (cursors[i] < lists[i].length) {
								selectedMatches.push(lists[i][cursors[i]++]);
								anyAdded = true;
							}
						}
					}
				}
				const nextSkip = skipFiles + windowFiles.length;
				const limitMessage = fileLimitReached
					? `Showing files ${skipFiles + 1}-${nextSkip} of ${totalFilesLabel}. Use skip=${nextSkip} for the next page, or narrow paths/pattern.`
					: "";
				const { record: recordFile, list: fileList } = createFileRecorder();
				const fileMatchCounts = new Map<string, number>();
				// Directory/multi-target scopes: native reports files skipped because
				// they exceed its size window and cannot name them; point at `read`.
				const oversizedScanNote =
					skippedOversizedCount > 0
						? `Skipped ${skippedOversizedCount} large file(s) beyond native grep's size window; use \`read\` for their contents`
						: undefined;
				// Binary files are searched only when named; native lists the ones whose content matches.
				const binaryNote =
					binaryMatches.length > 0
						? `Binary files also match (name one as \`path\` to search it as text): ${formatCappedFiles(
								binaryMatches.map(file => formatPathRelativeToCwd(file, this.session.cwd)),
							)}`
						: undefined;
				const archiveNote =
					archiveUnreadable.length > 0
						? `Skipped archive entries (search supports text members only): ${archiveUnreadable.join(", ")}`
						: undefined;
				// Suppress entries we already explained via archiveNote — they would otherwise
				// double up (the unreadable selector also failed the scope's existence check).
				const archiveUnreadablePaths = new Set(archiveUnreadable.map(s => s.replace(/ \(.*\)$/, "")));
				const missingPathsForNote = missingPaths.filter(p => !archiveUnreadablePaths.has(p));
				const missingPathsNote =
					missingPathsForNote.length > 0 ? `Skipped missing paths: ${missingPathsForNote.join(", ")}` : undefined;
				const literalFallbackNote = result.literalFallback
					? `[Invalid regex (${sanitizeText(result.literalFallback)}); searched as literal text]`
					: undefined;
				const warningNote =
					[literalFallbackNote, missingPathsNote, archiveNote, oversizedScanNote, binaryNote]
						.filter((s): s is string => Boolean(s))
						.join("\n") || undefined;
				if (selectedMatches.length === 0) {
					const details: GrepToolDetails = {
						scopePath,
						searchPath,
						cwd: this.session.cwd,
						matchCount: 0,
						fileCount: 0,
						files: [],
						truncated: false,
						missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
					};
					const skipPastEnd = canPaginate && normalizedSkip > 0 && totalFiles > 0 && skipFiles >= totalFiles;
					const noMatchText = skipPastEnd
						? `No more results (${totalFilesLabel} files total; skip=${normalizedSkip} is past the end)`
						: binaryNote
							? "No matches in text files"
							: "No matches found";
					// A directory search that respected .gitignore and found nothing says whether
					// ignored files would have matched, so "no matches" is not read as absence.
					let ignoredNote: string | undefined;
					if (useGitignore && isDirectory && !multiTargets && !exactFilePaths && !skipPastEnd) {
						const ignored = await grep({
							...query,
							path: searchPath,
							glob: globFilter,
							recursive: bareGlob,
							exclude: exclusionsForRoot(exclusions, this.session.cwd, searchPath),
							gitignore: false,
							maxCount: 1,
							mode: GrepOutputMode.FilesWithMatches,
							timeoutMs: GITIGNORE_PROBE_TIMEOUT_MS,
						}).catch(error => {
							// Best effort: a probe that times out leaves the plain no-match result.
							if (signal?.aborted) throw error;
							return undefined;
						});
						const example = ignored?.matches[0]?.path;
						if (example !== undefined) {
							ignoredNote = `Gitignored files match (e.g. ${formatPath(example)}); pass \`gitignore: false\` to search them.`;
						}
					}
					const text = [noMatchText, ignoredNote, warningNote].filter(Boolean).join("\n");
					return toolResult(details).text(text).done();
				}
				const outputLines: string[] = [];
				let linesTruncated = false;
				const matchesByFile = new Map<string, GrepMatch[]>();
				for (const match of selectedMatches) {
					const relativePath = formatPath(match.path);
					recordFile(relativePath);
					if (!matchesByFile.has(relativePath)) {
						matchesByFile.set(relativePath, []);
					}
					matchesByFile.get(relativePath)!.push(match);
				}
				const displayLines: string[] = [];
				const hashContexts = new Map<string, { tag: string }>();
				if (baseDisplayMode.hashLines) {
					for (const relativePath of fileList) {
						if (archiveDisplaySet.has(relativePath)) continue;
						const absoluteFilePath = path.resolve(this.session.cwd, relativePath);
						if (isImmutableSourcePath(absoluteFilePath, immutableSourcePaths)) continue;
						// Mint a whole-file content tag so any anchor validates while the
						// file is unchanged; over-cap / unreadable files get no tag (and
						// therefore plain, non-editable line output).
						const tag = await recordFileSnapshot(this.session, absoluteFilePath);
						if (tag) hashContexts.set(relativePath, { tag });
					}
				}
				const renderMatchesForFile = (relativePath: string): { model: string[]; display: string[] } => {
					const modelOut: string[] = [];
					const displayOut: string[] = [];
					const fileMatches = matchesByFile.get(relativePath) ?? [];
					const hashContext = hashContexts.get(relativePath);
					const useHashLines = hashContext !== undefined;
					const lineNumberWidth = fileMatches.reduce((width, match) => {
						let nextWidth = Math.max(width, String(match.lineNumber).length);
						for (const ctx of match.contextBefore ?? []) {
							nextWidth = Math.max(nextWidth, String(ctx.lineNumber).length);
						}
						for (const ctx of match.contextAfter ?? []) {
							nextWidth = Math.max(nextWidth, String(ctx.lineNumber).length);
						}
						return nextWidth;
					}, 0);
					let lastEmittedLine: number | undefined;
					const gutterPad = " ".repeat(lineNumberWidth + 1);
					for (const match of fileMatches) {
						const pushLine = (lineNumber: number, line: string, isMatch: boolean) => {
							if (lastEmittedLine !== undefined && lineNumber > lastEmittedLine + 1) {
								modelOut.push("...");
								displayOut.push(`${gutterPad}│...`);
							}
							modelOut.push(formatMatchLine(lineNumber, line, isMatch, { useHashLines }));
							displayOut.push(formatCodeFrameLine(isMatch ? "*" : " ", lineNumber, line, lineNumberWidth));
							lastEmittedLine = lineNumber;
						};
						if (match.contextBefore) {
							for (const ctx of match.contextBefore) {
								pushLine(ctx.lineNumber, ctx.line, false);
							}
						}
						pushLine(match.lineNumber, match.line, true);
						if (match.truncated) linesTruncated = true;
						if (match.contextAfter) {
							for (const ctx of match.contextAfter) {
								pushLine(ctx.lineNumber, ctx.line, false);
							}
						}
						fileMatchCounts.set(relativePath, (fileMatchCounts.get(relativePath) ?? 0) + 1);
					}
					if (hashContext?.tag) {
						const absoluteFilePath = path.resolve(this.session.cwd, relativePath);
						recordSeenLinesFromBody(this.session, absoluteFilePath, hashContext.tag, modelOut.join("\n"));
					}
					return { model: modelOut, display: displayOut };
				};
				const useGroupedOutput = isDirectory || isMultiScope;
				if (useGroupedOutput) {
					const grouped = formatGroupedFiles(fileList, relativePath => {
						const rendered = renderMatchesForFile(relativePath);
						const hashContext = hashContexts.get(relativePath);
						return {
							modelLines: rendered.model,
							displayLines: rendered.display,
							headerSuffix: hashContext?.tag ? `#${hashContext.tag}` : "",
							skip: rendered.model.length === 0,
						};
					});
					outputLines.push(...grouped.model);
					displayLines.push(...grouped.display);
				} else {
					for (const relativePath of fileList) {
						const rendered = renderMatchesForFile(relativePath);
						if (rendered.model.length === 0) continue;
						if (outputLines.length > 0) {
							outputLines.push("");
							displayLines.push("");
						}
						const hashContext = hashContexts.get(relativePath);
						if (hashContext?.tag) {
							outputLines.push(formatHashlineHeader(relativePath, hashContext.tag));
						}
						outputLines.push(...rendered.model);
						displayLines.push(...rendered.display);
					}
				}
				if (limitMessage) {
					outputLines.push("", limitMessage);
				}
				if (warningNote) {
					outputLines.push("", warningNote);
				}
				const rawOutput = outputLines.join("\n");
				const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
				const output = truncation.content;
				const displayText = displayLines.join("\n");
				const truncated = Boolean(
					fileLimitReached ||
						perFileLimitReached ||
						result.limitReached ||
						truncation.truncated ||
						linesTruncated,
				);
				const details: GrepToolDetails = {
					scopePath,
					searchPath,
					cwd: this.session.cwd,
					matchCount: selectedMatches.length,
					fileCount: fileList.length,
					files: fileList,
					fileMatches: fileList.map(path => ({
						path,
						count: fileMatchCounts.get(path) ?? 0,
					})),
					truncated,
					fileLimitReached: fileLimitReached ? DEFAULT_FILE_LIMIT : undefined,
					perFileLimitReached: perFileLimitReached ? perFileMatchCap : undefined,
					displayContent: displayText,
					missingPaths: missingPaths.length > 0 ? missingPaths : undefined,
				};
				if (truncation.truncated) details.truncation = truncation;
				if (linesTruncated) details.linesTruncated = true;
				const resultBuilder = toolResult(details)
					.text(output)
					.limits({ columnMax: linesTruncated ? DEFAULT_MAX_COLUMN : undefined });
				if (truncation.truncated) {
					resultBuilder.truncation(truncation, { direction: "head" });
				}
				return resultBuilder.done();
			} finally {
				await cleanupArchiveScratch();
			}
		});
	}
}
