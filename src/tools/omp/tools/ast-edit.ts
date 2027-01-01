import * as path from "node:path";
import { type AstReplaceChange, type AstReplaceFileChange, astEdit } from "@oh-my-pi/pi-natives";
import { $envpos, untilAborted } from "@oh-my-pi/pi-utils";
import { formatHashlineHeader } from "../edit/hashline-format.ts";
import { normalizeToLF } from "../edit/normalize.ts";
import { canonicalSnapshotKey, getEditStore } from "../../omp/edit/file-snapshot-store.ts";
import { resolveFileDisplayMode } from "../../omp/utils/file-display-mode.ts";
import { missingGrammarsNote, rerunWithGrammars } from "../../omp/utils/grammars.ts";
import type { ToolSession } from "../sdk";
import { parseReadUrlTarget } from "./url-target";
import { createFileRecorder, formatResultPath } from "./file-recorder";
import type { FileMutations } from "./file-mutations.ts";
import { formatGroupedFiles } from "./grouped-file-output";
import type { OutputMeta } from "../../omp/tools/output-meta.ts";
import { expandDelimitedPathEntries, resolveToCwd, resolveToolSearchScope } from "../../omp/tools/path-utils.ts";
import { PREVIEW_PENDING_NOTICE, queueResolveHandler } from "./resolve.ts";
import { capParseErrors, formatCodeFrameLine, formatCount, formatParseErrors } from "../../omp/tools/render-utils.ts";
import { ToolError } from "../../omp/tools/tool-errors.ts";
import { toolResult } from "../../omp/tools/tool-result.ts";
import type { AgentToolResult } from "./tool-types.ts";

export interface AstEditInput {
	/** `pat` → `out` rewrite rules. */
	ops: ReadonlyArray<{ pat: string; out: string }>;
	/** Files, directories, or globs to rewrite. */
	paths: string[];
}

interface AstEditCallOptions {
	rewrites: Record<string, string>;
	dryRun: boolean;
	maxFiles: number;
	failOnParseError: boolean;
	signal?: AbortSignal;
}

interface AstEditAggregatedResult {
	changes: AstReplaceChange[];
	fileChanges: AstReplaceFileChange[];
	totalReplacements: number;
	filesTouched: number;
	filesSearched: number;
	applied: boolean;
	limitReached: boolean;
	parseErrors?: string[];
	missingGrammars?: string[];
}

async function runAstEditTargets(
	targets: Array<{ basePath: string; glob?: string }>,
	commonBasePath: string,
	options: AstEditCallOptions,
): Promise<AstEditAggregatedResult> {
	const aggregatedChanges: AstReplaceChange[] = [];
	const fileCounts = new Map<string, number>();
	const parseErrors: string[] = [];
	const missingGrammars = new Set<string>();
	let totalReplacements = 0;
	let filesSearched = 0;
	let limitReached = false;
	let applied = !options.dryRun;
	for (const target of targets) {
		const targetResult = await astEdit({
			rewrites: options.rewrites,
			path: target.basePath,
			glob: target.glob,
			dryRun: options.dryRun,
			maxFiles: options.maxFiles,
			failOnParseError: options.failOnParseError,
			signal: options.signal,
		});
		totalReplacements += targetResult.totalReplacements;
		filesSearched += targetResult.filesSearched;
		limitReached = limitReached || targetResult.limitReached;
		applied = applied && targetResult.applied;
		if (targetResult.parseErrors) parseErrors.push(...targetResult.parseErrors);
		for (const language of targetResult.missingGrammars ?? []) missingGrammars.add(language);
		for (const change of targetResult.changes) {
			const absolute = path.resolve(target.basePath, change.path);
			const rebased = path.relative(commonBasePath, absolute).replace(/\\/g, "/");
			aggregatedChanges.push({ ...change, path: rebased });
		}
		for (const fileChange of targetResult.fileChanges) {
			const absolute = path.resolve(target.basePath, fileChange.path);
			const rebased = path.relative(commonBasePath, absolute).replace(/\\/g, "/");
			fileCounts.set(rebased, (fileCounts.get(rebased) ?? 0) + fileChange.count);
		}
	}
	const fileChanges: AstReplaceFileChange[] = Array.from(fileCounts, ([changePath, count]) => ({
		path: changePath,
		count,
	}));
	return {
		changes: aggregatedChanges,
		fileChanges,
		totalReplacements,
		filesTouched: fileChanges.length,
		filesSearched,
		applied,
		limitReached,
		parseErrors: parseErrors.length > 0 ? parseErrors : undefined,
		missingGrammars: missingGrammars.size > 0 ? [...missingGrammars] : undefined,
	};
}

function runAstEditOnce(
	targets: Array<{ basePath: string; glob?: string }> | undefined,
	resolvedSearchPath: string,
	globFilter: string | undefined,
	options: AstEditCallOptions,
): Promise<AstEditAggregatedResult> {
	if (targets) {
		return runAstEditTargets(targets, resolvedSearchPath, options);
	}
	return astEdit({
		rewrites: options.rewrites,
		path: resolvedSearchPath,
		glob: globFilter,
		dryRun: options.dryRun,
		maxFiles: options.maxFiles,
		failOnParseError: options.failOnParseError,
		signal: options.signal,
	});
}

export interface AstEditToolDetails {
	totalReplacements: number;
	filesTouched: number;
	filesSearched: number;
	applied: boolean;
	limitReached: boolean;
	parseErrors?: string[];
	/** Total parse error count before {@link PARSE_ERRORS_LIMIT} capping. Omitted when no errors. */
	parseErrorsTotal?: number;
	scopePath?: string;
	files?: string[];
	fileReplacements?: Array<{ path: string; count: number }>;
	meta?: OutputMeta;
	/** Pre-formatted text for the user-visible TUI render. Mirrors `result.text` lines but uses
	 * a `│` gutter (no model-only hashline anchors). The TUI uses this directly so it never parses model-facing text. */
	displayContent?: string;
	/** Absolute base directory used during the edit. Used by the renderer to resolve
	 * display-relative paths to absolute paths for OSC 8 hyperlinks. */
	searchPath?: string;
	/** Session cwd at edit time. Display header paths are cwd-relative, so the
	 * renderer resolves them against this; `searchPath` is the scope target. */
	cwd?: string;
}

/**
 * Structural rewrite in two steps: this call shows what would change, `ast_edit_apply` writes it.
 *
 * DSH deviation: both steps hold the whole scope. A file someone else is halfway through writing
 * looks like one without a match, and `apply` may find matches the preview did not have.
 */
export class AstEditTool {
	readonly name = "ast_edit";

	constructor(
		private readonly session: ToolSession,
		private readonly mutations: FileMutations,
	) {}

	async execute(params: AstEditInput, signal?: AbortSignal): Promise<AgentToolResult<AstEditToolDetails>> {
		return untilAborted(signal, async () => {
			const ops = params.ops.map((entry, index) => {
				if (entry.pat.length === 0) {
					throw new ToolError(`\`ops[${index}].pat\` must be a non-empty pattern`);
				}
				return [entry.pat, entry.out] as const;
			});
			if (ops.length === 0) {
				throw new ToolError("`ops` must include at least one op entry");
			}
			const seenPatterns = new Set<string>();
			for (const [pat] of ops) {
				if (seenPatterns.has(pat)) {
					throw new ToolError(`Duplicate rewrite pattern: ${pat}`);
				}
				seenPatterns.add(pat);
			}
			const normalizedRewrites = Object.fromEntries(ops);
			const maxFiles = $envpos("PI_MAX_AST_FILES", 1000);

			const scope = await resolveToolSearchScope({
				rawPaths: await expandDelimitedPathEntries(params.paths, this.session.cwd),
				cwd: this.session.cwd,
				action: "rewrite",
				resolveExternalUrl: async rawPath => {
					if (!parseReadUrlTarget(rawPath)) return undefined;
					throw new ToolError(
						`Cannot rewrite external URL: ${rawPath}. Use \`read\` or \`search\` to inspect fetched web content; ast_edit only applies to local files.`,
					);
				},
			});
			const { searchPath: resolvedSearchPath, scopePath, isDirectory, multiTargets, globFilter } = scope;
			const scopeRoots = multiTargets?.map(target => target.basePath) ?? [resolvedSearchPath];

			return this.mutations.hold(scopeRoots, async () => {
				// Dry run, so a re-run after installing missing grammars cannot double-apply.
				const result = await rerunWithGrammars(() =>
					runAstEditOnce(multiTargets, resolvedSearchPath, globFilter, {
						rewrites: normalizedRewrites,
						dryRun: true,
						maxFiles,
						failOnParseError: false,
						signal,
					}),
				);
				const grammarNote = result.missingGrammars?.length ? missingGrammarsNote(result.missingGrammars) : undefined;

				const { errors: cappedParseErrors, total: parseErrorsTotal } = capParseErrors(result.parseErrors);
				const formatPath = (filePath: string): string =>
					formatResultPath(filePath, isDirectory, resolvedSearchPath, this.session.cwd);

				const { record: recordFile, list: fileList } = createFileRecorder();
				const fileReplacementCounts = new Map<string, number>();
				const changesByFile = new Map<string, AstReplaceChange[]>();
				for (const fileChange of result.fileChanges) {
					const relativePath = formatPath(fileChange.path);
					recordFile(relativePath);
					fileReplacementCounts.set(relativePath, (fileReplacementCounts.get(relativePath) ?? 0) + fileChange.count);
				}
				for (const change of result.changes) {
					const relativePath = formatPath(change.path);
					recordFile(relativePath);
					if (!changesByFile.has(relativePath)) {
						changesByFile.set(relativePath, []);
					}
					changesByFile.get(relativePath)!.push(change);
				}

				const baseDetails: AstEditToolDetails = {
					totalReplacements: result.totalReplacements,
					filesTouched: result.filesTouched,
					filesSearched: result.filesSearched,
					applied: result.applied,
					limitReached: result.limitReached,
					...(cappedParseErrors.length > 0 ? { parseErrors: cappedParseErrors, parseErrorsTotal } : {}),
					scopePath,
					searchPath: resolvedSearchPath,
					cwd: this.session.cwd,
					files: fileList,
					fileReplacements: [],
				};

				if (result.totalReplacements === 0) {
					const parseMessage = cappedParseErrors.length
						? `\n${formatParseErrors(cappedParseErrors, parseErrorsTotal).join("\n")}`
						: "";
					const grammarMessage = grammarNote ? `\n${grammarNote}` : "";
					return toolResult(baseDetails).text(`No replacements made${parseMessage}${grammarMessage}`).done();
				}

				const useHashLines = resolveFileDisplayMode(this.session).hashLines;
				const hashContexts = new Map<string, { tag: string }>();
				if (useHashLines) {
					const snapshotStore = getEditStore(this.session);
					for (const relativePath of fileList) {
						const absolutePath = path.resolve(this.session.cwd, relativePath);
						try {
							const fullText = normalizeToLF(await Bun.file(absolutePath).text());
							const tag = snapshotStore.recordSnapshot(canonicalSnapshotKey(absolutePath), fullText);
							hashContexts.set(relativePath, { tag });
						} catch {
							// Best-effort: if a file disappears between ast-edit and rendering, emit plain line output.
						}
					}
				}
				const outputLines: string[] = [];
				const displayLines: string[] = [];
				const renderChangesForFile = (relativePath: string): { model: string[]; display: string[] } => {
					const modelOut: string[] = [];
					const displayOut: string[] = [];
					const fileChanges = changesByFile.get(relativePath) ?? [];
					const hashContext = hashContexts.get(relativePath);
					const lineNumberWidth = fileChanges.reduce(
						(width, change) => Math.max(width, String(change.startLine).length),
						0,
					);
					for (const change of fileChanges) {
						const beforeFirstLine = change.before.split("\n", 1)[0] ?? "";
						const afterFirstLine = change.after.split("\n", 1)[0] ?? "";
						const beforeLine = beforeFirstLine.slice(0, 120);
						const afterLine = afterFirstLine.slice(0, 120);
						const beforeRef = hashContext ? `${change.startLine}` : `${change.startLine}:${change.startColumn}`;
						const afterRef = hashContext ? `${change.startLine}` : `${change.startLine}:${change.startColumn}`;
						const lineSeparator = hashContext ? ":" : " ";
						modelOut.push(`-${beforeRef}${lineSeparator}${beforeLine}`);
						modelOut.push(`+${afterRef}${lineSeparator}${afterLine}`);
						displayOut.push(formatCodeFrameLine("-", change.startLine, beforeLine, lineNumberWidth));
						displayOut.push(formatCodeFrameLine("+", change.startLine, afterLine, lineNumberWidth));
					}
					return { model: modelOut, display: displayOut };
				};

				if (isDirectory) {
					const grouped = formatGroupedFiles(fileList, relativePath => {
						const rendered = renderChangesForFile(relativePath);
						const count = fileReplacementCounts.get(relativePath) ?? 0;
						const hashContext = hashContexts.get(relativePath);
						const hashSuffix = hashContext ? `#${hashContext.tag}` : "";
						return {
							headerSuffix: `${hashSuffix} (${formatCount("replacement", count)})`,
							modelLines: rendered.model,
							displayLines: rendered.display,
							skip: rendered.model.length === 0,
						};
					});
					outputLines.push(...grouped.model);
					displayLines.push(...grouped.display);
				} else {
					for (const relativePath of fileList) {
						const rendered = renderChangesForFile(relativePath);
						if (rendered.model.length === 0) continue;
						if (outputLines.length > 0) {
							outputLines.push("");
							displayLines.push("");
						}
						const hashContext = hashContexts.get(relativePath);
						if (hashContext) {
							outputLines.push(formatHashlineHeader(relativePath, hashContext.tag));
						}
						outputLines.push(...rendered.model);
						displayLines.push(...rendered.display);
					}
				}

				const fileReplacements = fileList.map(filePath => ({
					path: filePath,
					count: fileReplacementCounts.get(filePath) ?? 0,
				}));
				if (result.limitReached) {
					outputLines.push("", "Limit reached; narrow paths.");
				}
				if (cappedParseErrors.length) {
					outputLines.push("", ...formatParseErrors(cappedParseErrors, parseErrorsTotal));
				}
				if (grammarNote) {
					outputLines.push("", grammarNote);
				}

				const previewReplacementPlural = result.totalReplacements !== 1 ? "s" : "";
				const previewFilePlural = result.filesTouched !== 1 ? "s" : "";
				signal?.throwIfAborted(); // the caller is gone: nobody has seen this preview
				queueResolveHandler(this.session, {
					label: `AST Edit: ${result.totalReplacements} replacement${previewReplacementPlural} in ${result.filesTouched} file${previewFilePlural}`,
					sourceToolName: this.name,
					apply: () => this.mutations.hold(scopeRoots, async files => {
						for (const filePath of fileList) await files.admitInPlace(resolveToCwd(filePath, this.session.cwd));
						const applyResult = await runAstEditOnce(multiTargets, resolvedSearchPath, globFilter, {
							rewrites: normalizedRewrites,
							dryRun: false,
							maxFiles,
							failOnParseError: false,
						});
						const { errors: cappedApplyParseErrors, total: applyParseErrorsTotal } = capParseErrors(
							applyResult.parseErrors,
						);
						const { record: recordAppliedFile, list: appliedFileList } = createFileRecorder();
						const appliedFileReplacementCounts = new Map<string, number>();
						for (const fileChange of applyResult.fileChanges) {
							const relativePath = formatPath(fileChange.path);
							recordAppliedFile(relativePath);
							appliedFileReplacementCounts.set(
								relativePath,
								(appliedFileReplacementCounts.get(relativePath) ?? 0) + fileChange.count,
							);
						}
						for (const change of applyResult.changes) {
							recordAppliedFile(formatPath(change.path));
						}
						// The preview minted tags from pre-apply content; the rewrite just
						// invalidated them. Re-record post-apply snapshots (canonical keys)
						// so the model's next hashline edit anchors against fresh tags.
						const freshTagLines: string[] = [];
						if (useHashLines) {
							const snapshotStore = getEditStore(this.session);
							for (const relativePath of appliedFileList) {
								const appliedAbsolutePath = path.resolve(this.session.cwd, relativePath);
								try {
									const fullText = normalizeToLF(await Bun.file(appliedAbsolutePath).text());
									const freshTag = snapshotStore.recordSnapshot(canonicalSnapshotKey(appliedAbsolutePath), fullText);
									freshTagLines.push(formatHashlineHeader(relativePath, freshTag));
								} catch {
									// File disappeared between apply and re-read; skip its tag.
								}
							}
						}
						const appliedFileReplacements = appliedFileList.map(filePath => ({
							path: filePath,
							count: appliedFileReplacementCounts.get(filePath) ?? 0,
						}));
						const appliedDetails: AstEditToolDetails = {
							totalReplacements: applyResult.totalReplacements,
							filesTouched: applyResult.filesTouched,
							filesSearched: applyResult.filesSearched,
							applied: applyResult.applied,
							limitReached: applyResult.limitReached,
							...(cappedApplyParseErrors.length > 0
								? { parseErrors: cappedApplyParseErrors, parseErrorsTotal: applyParseErrorsTotal }
								: {}),
							scopePath,
							files: appliedFileList,
							fileReplacements: appliedFileReplacements,
						};
						const stalePreview =
							applyResult.totalReplacements !== result.totalReplacements ||
							applyResult.filesTouched !== result.filesTouched ||
							fileList.some(
								filePath => appliedFileReplacementCounts.get(filePath) !== fileReplacementCounts.get(filePath),
							) ||
							appliedFileList.some(
								filePath => fileReplacementCounts.get(filePath) !== appliedFileReplacementCounts.get(filePath),
							);
						if (stalePreview) {
							const staleText =
								applyResult.totalReplacements === 0
									? `Preview is stale / no longer matches; no replacements were applied. Preview expected ${result.totalReplacements} replacement${previewReplacementPlural} in ${result.filesTouched} file${previewFilePlural}.`
									: applyResult.totalReplacements < result.totalReplacements
										? `Preview is stale / no longer matches; only ${applyResult.totalReplacements} of ${result.totalReplacements} replacements were applied in ${applyResult.filesTouched} of ${result.filesTouched} files.`
										: `Preview is stale / no longer matches; applied ${applyResult.totalReplacements} replacements but preview expected ${result.totalReplacements}.`;
							const staleWithTags =
								freshTagLines.length > 0 ? `${staleText}\n${freshTagLines.join("\n")}` : staleText;
							return { ...toolResult(appliedDetails).text(staleWithTags).done(), isError: true };
						}
						const appliedReplacementPlural = applyResult.totalReplacements !== 1 ? "s" : "";
						const appliedFilePlural = applyResult.filesTouched !== 1 ? "s" : "";
						const appliedText = `Applied ${applyResult.totalReplacements} replacement${appliedReplacementPlural} in ${applyResult.filesTouched} file${appliedFilePlural}.`;
						const text = freshTagLines.length > 0 ? `${appliedText}\n${freshTagLines.join("\n")}` : appliedText;
						return toolResult(appliedDetails).text(text).done();
					}),
				});
				// The diff alone reads like an applied edit; say that it is not.
				outputLines.unshift(PREVIEW_PENDING_NOTICE, "");

				const details: AstEditToolDetails = {
					...baseDetails,
					fileReplacements,
					displayContent: displayLines.join("\n"),
				};
				return toolResult(details).text(outputLines.join("\n")).done();
			}, signal);
		});
	}
}
