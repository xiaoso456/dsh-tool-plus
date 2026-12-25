import type { ToolSession } from "../../omp/sdk.ts";
import { truncateHead } from "../../omp/session/streaming-output.ts";
import { applyListLimit } from "../../omp/tools/list-limit.ts";
import { resolveReadPath } from "../../omp/tools/path-utils.ts";
import type { ReadToolDetails } from "./read";
import { prependSuffixResolutionNotice } from "./read-format";
import {
	findSuffixMatchCached,
	isNotFoundError,
	isRemoteMountPath,
	type SuffixMatchCache,
} from "./read-path-resolution";
import { runSqlite } from "./sqlite-client.ts";
import type { SqliteSelector } from "./sqlite-operations.ts";
import {
	isSqliteFile,
	parseSqlitePathCandidates,
	parseSqliteSelector,
	renderPage,
	renderQueryResult,
	renderRow,
	renderSchema,
	renderTableList,
} from "../../omp/tools/sqlite-reader.ts";
import { toolResult } from "../../omp/tools/tool-result.ts";
import type { AgentToolResult } from "./tool-types.ts";

interface ResolvedSqliteReadPath {
	absolutePath: string;
	sqliteSubPath: string;
	queryString: string;
	suffixResolution?: { from: string; to: string };
}
export async function resolveSqliteReadPath(
	session: ToolSession,
	readPath: string,
	suffixCache: SuffixMatchCache,
	signal?: AbortSignal,
): Promise<ResolvedSqliteReadPath | null> {
	const candidates = parseSqlitePathCandidates(readPath);
	for (const candidate of candidates) {
		let absolutePath = resolveReadPath(candidate.sqlitePath, session.cwd);
		let suffixResolution: { from: string; to: string } | undefined;

		try {
			const stat = await Bun.file(absolutePath).stat();
			if (stat.isDirectory()) continue;
			if (!(await isSqliteFile(absolutePath))) continue;

			return {
				absolutePath,
				sqliteSubPath: candidate.subPath,
				queryString: candidate.queryString,
				suffixResolution,
			};
		} catch (error) {
			if (!isNotFoundError(error) || isRemoteMountPath(absolutePath)) continue;

			const suffixMatch = await findSuffixMatchCached(session, suffixCache, candidate.sqlitePath, signal);
			if (!suffixMatch) continue;

			try {
				const retryStat = await Bun.file(suffixMatch.absolutePath).stat();
				if (retryStat.isDirectory()) continue;
				if (!(await isSqliteFile(suffixMatch.absolutePath))) continue;

				absolutePath = suffixMatch.absolutePath;
				suffixResolution = { from: candidate.sqlitePath, to: suffixMatch.displayPath };
				return {
					absolutePath,
					sqliteSubPath: candidate.subPath,
					queryString: candidate.queryString,
					suffixResolution,
				};
			} catch (retryError) {
				if (!isNotFoundError(retryError)) {
					throw retryError;
				}
			}
		}
	}

	return null;
}
export async function readSqlite(
	{ absolutePath, sqliteSubPath, queryString, suffixResolution }: ResolvedSqliteReadPath,
	signal?: AbortSignal,
): Promise<AgentToolResult<ReadToolDetails>> {
	const selector = parseSqliteSelector(sqliteSubPath, queryString);
	const details: ReadToolDetails = { resolvedPath: absolutePath, suffixResolution };

	if (selector.kind === "list") {
		const listLimit = applyListLimit(await runSqlite(absolutePath, selector, signal), { limit: 500 });
		const output = prependSuffixResolutionNotice(renderTableList(listLimit.items), suffixResolution);
		const truncation = truncateHead(output, { maxLines: Number.MAX_SAFE_INTEGER });
		details.truncation = truncation.truncated ? truncation : undefined;
		const resultBuilder = toolResult<ReadToolDetails>(details)
			.text(truncation.content)
			.sourcePath(absolutePath)
			.limits({ resultLimit: listLimit.meta.resultLimit?.reached });
		if (truncation.truncated) {
			resultBuilder.truncation(truncation, { direction: "head" });
		}
		return resultBuilder.done();
	}
	return toolResult<ReadToolDetails>(details)
		.text(prependSuffixResolutionNotice(await readSelection(absolutePath, selector, signal), suffixResolution))
		.sourcePath(absolutePath)
		.done();
}

async function readSelection(
	file: string,
	selector: Exclude<SqliteSelector, { kind: "list" }>,
	signal?: AbortSignal,
): Promise<string> {
	switch (selector.kind) {
		case "schema": {
			const { sql, sample } = await runSqlite(file, selector, signal);
			return renderSchema(sql, selector.table, sample);
		}
		case "row": {
			const row = await runSqlite(file, selector, signal);
			return row ? renderRow(row) : `No row found in table '${selector.table}' for key '${selector.key}'.`;
		}
		case "query":
			return renderPage(await runSqlite(file, selector, signal), selector);
		case "raw":
			return renderQueryResult(await runSqlite(file, selector, signal));
	}
}
