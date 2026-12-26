/**
 * How a database is addressed (`data.db:users?limit=5`) and how its rows read as text.
 * The queries themselves are in `sqlite-operations.ts`.
 */
import { formatBytes, replaceTabs, truncateToWidth } from "./render-utils";
import type { SqliteCell, SqlitePage, SqliteRows, SqliteSelector, SqliteTableSummary, TableRowCount } from "./sqlite-operations.ts";
import { ToolError } from "./tool-errors";

const SQLITE_MAGIC = new Uint8Array([
	0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
]);

export function looksLikeSqlite(bytes: Uint8Array): boolean {
	if (bytes.byteLength < SQLITE_MAGIC.byteLength) return false;
	for (const [index, byte] of SQLITE_MAGIC.entries()) {
		if (bytes[index] !== byte) return false;
	}
	return true;
}
const SQLITE_PATH_PATTERN = /\.(?:sqlite3?|db3?)(?=(?::|\?|$))/gi;
const DEFAULT_QUERY_LIMIT = 20;
const DEFAULT_SCHEMA_SAMPLE_LIMIT = 5;
const MAX_QUERY_LIMIT = 500;
const MAX_RENDER_WIDTH = 120;
const MAX_COLUMN_WIDTH = 40;
/**
 * Floor for each ASCII-table column. At width 2 (or 1) every multi-char cell
 * collapses to a lone ellipsis, so the renderer keeps each column wide enough
 * to show at least one real glyph alongside the ellipsis (e.g. `Fo…`). When a
 * row has too many columns to honor this floor inside `MAX_RENDER_WIDTH`,
 * `buildAsciiTable` falls back to per-row vertical blocks via
 * {@link buildVerticalBlocks} — issue #3107.
 */
const MIN_COLUMN_WIDTH = 3;
/** Separator overhead per column in the ASCII table (`" | "`). */
const COLUMN_SEPARATOR_WIDTH = 3;
/** Constant frame overhead added once to every row (leading `"|"` + trailing `" |"` after the per-column accounting). */
const TABLE_FRAME_WIDTH = 1;
export interface SqlitePathCandidate {
	sqlitePath: string;
	subPath: string;
	queryString: string;
}

function splitSqliteRemainder(remainder: string): { subPath: string; queryString: string } {
	const queryIndex = remainder.indexOf("?");
	if (queryIndex === -1) {
		return {
			subPath: remainder.replace(/^:+/, ""),
			queryString: "",
		};
	}

	return {
		subPath: remainder.slice(0, queryIndex).replace(/^:+/, ""),
		queryString: remainder.slice(queryIndex + 1),
	};
}

function sanitizeCell(value: string): string {
	return replaceTabs(value).replaceAll(/\r?\n/g, "\\n");
}

function cellText(cell: SqliteCell | undefined): string {
	if (cell === undefined) return "";
	return typeof cell === "string" ? cell : `<BLOB ${formatBytes(cell.blobBytes)}>`;
}

function padCell(value: string, width: number): string {
	const truncated = truncateToWidth(sanitizeCell(value), Math.max(width, MIN_COLUMN_WIDTH));
	const visibleWidth = Bun.stringWidth(truncated);
	if (visibleWidth >= width) {
		return truncated;
	}
	return `${truncated}${" ".repeat(width - visibleWidth)}`;
}

/**
 * Width budget the ASCII layout needs at the floor (each column at
 * `MIN_COLUMN_WIDTH`). When this exceeds `MAX_RENDER_WIDTH`, no choice of
 * per-column widths can fit the header inside the budget — every cell is then
 * forced down to width 1 by the shrink loop, rendering as a lone ellipsis, and
 * the right edge is still chopped by the final per-line truncation (#3107).
 */
function tableFitsAtMinimum(columnCount: number): boolean {
	return MIN_COLUMN_WIDTH * columnCount + COLUMN_SEPARATOR_WIDTH * columnCount + TABLE_FRAME_WIDTH <= MAX_RENDER_WIDTH;
}

/**
 * Vertical fallback used when a table has too many columns to fit horizontally
 * (>19 at the default 120-cell budget). Each row becomes a labelled block of
 * `column: value` lines, mirroring `psql`'s expanded display mode. Column
 * names are right-padded so colons align; the value is left raw and the whole
 * line is truncated at `MAX_RENDER_WIDTH`.
 */
function buildVerticalBlocks({ columns, rows }: SqliteRows): string {
	if (rows.length === 0) {
		return "(no rows)";
	}
	let nameWidth = MIN_COLUMN_WIDTH;
	for (const column of columns) {
		nameWidth = Math.max(nameWidth, Bun.stringWidth(sanitizeCell(column)));
	}
	nameWidth = Math.min(MAX_COLUMN_WIDTH, nameWidth);
	return rows
		.map((row, index) => {
			const block = [`── Row ${index + 1} ──`];
			for (const [index, column] of columns.entries()) {
				const name = padCell(column, nameWidth);
				const value = sanitizeCell(cellText(row[index]));
				block.push(truncateToWidth(`${name}: ${value}`, MAX_RENDER_WIDTH));
			}
			return block.join("\n");
		})
		.join("\n\n");
}

function buildAsciiTable({ columns, rows }: SqliteRows): string {
	if (columns.length === 0) {
		return rows.length === 0 ? "(no rows)" : "(rows returned without named columns)";
	}
	if (!tableFitsAtMinimum(columns.length)) {
		return buildVerticalBlocks({ columns, rows });
	}

	const widths = columns.map(column =>
		Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Bun.stringWidth(sanitizeCell(column)))),
	);
	for (const row of rows) {
		for (const [index, width] of widths.entries()) {
			const cellWidth = Bun.stringWidth(sanitizeCell(cellText(row[index])));
			widths[index] = Math.max(width, Math.min(MAX_COLUMN_WIDTH, cellWidth));
		}
	}

	const overhead = columns.length * COLUMN_SEPARATOR_WIDTH + TABLE_FRAME_WIDTH;
	let totalWidth = widths.reduce((sum, width) => sum + width, 0) + overhead;
	while (totalWidth > MAX_RENDER_WIDTH) {
		let widestIndex = -1;
		let widestWidth = MIN_COLUMN_WIDTH;
		for (const [index, width] of widths.entries()) {
			if (width > widestWidth) {
				widestIndex = index;
				widestWidth = width;
			}
		}
		if (widestIndex === -1) break;
		widths[widestIndex] = Math.max(MIN_COLUMN_WIDTH, (widths[widestIndex] ?? MIN_COLUMN_WIDTH) - 1);
		totalWidth = widths.reduce((sum, width) => sum + width, 0) + overhead;
	}

	const header = `| ${columns.map((column, index) => padCell(column, widths[index] ?? MIN_COLUMN_WIDTH)).join(" | ")} |`;
	const divider = `| ${widths.map(width => "-".repeat(Math.max(width, MIN_COLUMN_WIDTH))).join(" | ")} |`;
	const lines = [header, divider];

	if (rows.length === 0) {
		lines.push("(no rows)");
		return lines.map(line => truncateToWidth(replaceTabs(line), MAX_RENDER_WIDTH)).join("\n");
	}

	for (const row of rows) {
		const cells = widths.map((width, index) => padCell(cellText(row[index]), width));
		lines.push(`| ${cells.join(" | ")} |`);
	}

	return lines.map(line => truncateToWidth(replaceTabs(line), MAX_RENDER_WIDTH)).join("\n");
}

function parseLimit(value: string | null, fallback: number): number {
	if (value === null || value.trim().length === 0) {
		return fallback;
	}

	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed < 1) {
		throw new ToolError(`SQLite limit must be a positive integer; got '${value}'`);
	}
	return Math.min(parsed, MAX_QUERY_LIMIT);
}

function parseOffset(value: string | null): number {
	if (value === null || value.trim().length === 0) {
		return 0;
	}

	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || parsed < 0) {
		throw new ToolError(`SQLite offset must be a non-negative integer; got '${value}'`);
	}
	return parsed;
}

export function parseSqlitePathCandidates(filePath: string): SqlitePathCandidate[] {
	const normalized = filePath.replace(/\\/g, "/");
	const seen = new Set<string>();
	const candidates: SqlitePathCandidate[] = [];

	let match: RegExpExecArray | null;
	while (true) {
		match = SQLITE_PATH_PATTERN.exec(normalized);
		if (match === null) {
			break;
		}

		const end = match.index + match[0].length;
		const sqlitePath = filePath.slice(0, end);
		const remainder = normalized.slice(end);
		const { subPath, queryString } = splitSqliteRemainder(remainder);
		const key = `${sqlitePath}\0${subPath}\0${queryString}`;
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push({ sqlitePath, subPath, queryString });
	}

	return candidates.sort((left, right) => right.sqlitePath.length - left.sqlitePath.length);
}

export async function isSqliteFile(absolutePath: string): Promise<boolean> {
	try {
		return looksLikeSqlite(await Bun.file(absolutePath).slice(0, SQLITE_MAGIC.byteLength).bytes());
	} catch {
		return false;
	}
}

const FORBIDDEN_WHERE_KEYWORDS = new Set([
	"limit",
	"offset",
	"union",
	"intersect",
	"except",
	"attach",
	"detach",
	"pragma",
]);

const COMMENT_OR_TERMINATOR_ERROR =
	"SQLite 'where' clause must not contain comments or statement terminators; use '?q=SELECT ...' for raw SQL";
const FORBIDDEN_KEYWORD_ERROR =
	"SQLite 'where' clause must not contain LIMIT/OFFSET/UNION/INTERSECT/EXCEPT/ATTACH/DETACH/PRAGMA; use '?q=SELECT ...' for raw SQL";

/**
 * Scans a `where=` clause character-by-character, tracking single- and double-quoted
 * string literals, and rejects SQL control syntax that would otherwise let the
 * structured helper path escape the bound `LIMIT ? OFFSET ?` pagination:
 *
 * - comments (`--`, `/* ... *\/`) and statement terminators (`;`) outside quotes
 * - pagination / attach / pragma keywords outside quotes
 *
 * Raw SQL remains available through `?q=SELECT ...`.
 */
function findWhereClauseViolation(sql: string): string | null {
	let inSingleQuote = false;
	let inDoubleQuote = false;
	let tokenStart = -1;
	let keywordViolation: string | null = null;

	const flushToken = (end: number): void => {
		if (tokenStart < 0 || keywordViolation) {
			tokenStart = -1;
			return;
		}
		const token = sql.slice(tokenStart, end).toLowerCase();
		tokenStart = -1;
		if (FORBIDDEN_WHERE_KEYWORDS.has(token)) {
			keywordViolation = FORBIDDEN_KEYWORD_ERROR;
		}
	};

	for (let index = 0; index <= sql.length; index++) {
		const char = index < sql.length ? sql[index] : undefined;
		const next = index + 1 < sql.length ? sql[index + 1] : undefined;

		if (inSingleQuote) {
			if (char === "'" && next === "'") {
				index += 1;
				continue;
			}
			if (char === "'") {
				inSingleQuote = false;
			}
			continue;
		}
		if (inDoubleQuote) {
			if (char === '"' && next === '"') {
				index += 1;
				continue;
			}
			if (char === '"') {
				inDoubleQuote = false;
			}
			continue;
		}

		const isIdent = char !== undefined && /[A-Za-z0-9_]/.test(char);
		if (isIdent) {
			if (tokenStart < 0) tokenStart = index;
			continue;
		}

		flushToken(index);

		if (char === undefined) break;
		if (char === "'") {
			inSingleQuote = true;
			continue;
		}
		if (char === '"') {
			inDoubleQuote = true;
			continue;
		}
		if (char === ";") return COMMENT_OR_TERMINATOR_ERROR;
		if ((char === "-" && next === "-") || (char === "/" && next === "*") || (char === "*" && next === "/")) {
			return COMMENT_OR_TERMINATOR_ERROR;
		}
	}

	return keywordViolation;
}

function validateWhereClause(where: string | undefined): string | undefined {
	if (!where) return undefined;
	const trimmed = where.trim();
	if (!trimmed) return undefined;
	const violation = findWhereClauseViolation(trimmed);
	if (violation) {
		throw new ToolError(violation);
	}
	return trimmed;
}

export function parseSqliteSelector(subPath: string, queryString: string): SqliteSelector {
	const normalizedSubPath = subPath.replace(/^:+/, "").trim();
	// A `+` is SQL here, not a form-encoded space; percent escapes still decode.
	const params = new URLSearchParams(queryString.replaceAll("+", "%2B"));
	const rawQuery = params.get("q");

	if (rawQuery !== null) {
		const otherKeys = [...params.keys()].filter(key => key !== "q");
		if (normalizedSubPath || otherKeys.length > 0) {
			throw new ToolError("SQLite raw queries cannot be combined with table selectors or pagination");
		}
		if (!rawQuery.trim()) {
			throw new ToolError("SQLite query parameter 'q' cannot be empty");
		}
		return { kind: "raw", sql: rawQuery };
	}

	if (!normalizedSubPath) {
		if (params.size > 0) {
			throw new ToolError("SQLite query parameters require a table selector or q=SELECT...");
		}
		return { kind: "list" };
	}

	const separatorIndex = normalizedSubPath.indexOf(":");
	const table = separatorIndex === -1 ? normalizedSubPath : normalizedSubPath.slice(0, separatorIndex);
	const key = separatorIndex === -1 ? undefined : normalizedSubPath.slice(separatorIndex + 1);
	if (!table) {
		throw new ToolError("SQLite selectors must include a table name");
	}

	if (key !== undefined && key.length > 0) {
		if (params.size > 0) {
			throw new ToolError("SQLite row lookups cannot be combined with query parameters");
		}
		return { kind: "row", table, key };
	}

	const where = validateWhereClause(params.get("where") ?? undefined);
	const order = params.get("order")?.trim() || undefined;
	const hasQueryParams = params.has("limit") || params.has("offset") || order !== undefined || where !== undefined;
	if (hasQueryParams) {
		const knownKeys = new Set(["limit", "offset", "order", "where"]);
		for (const keyName of params.keys()) {
			if (!knownKeys.has(keyName)) {
				throw new ToolError(`Unsupported SQLite query parameter '${keyName}'`);
			}
		}
		return {
			kind: "query",
			table,
			limit: parseLimit(params.get("limit"), DEFAULT_QUERY_LIMIT),
			offset: parseOffset(params.get("offset")),
			order,
			where,
		};
	}

	if (params.size > 0) {
		for (const keyName of params.keys()) {
			throw new ToolError(`Unsupported SQLite query parameter '${keyName}'`);
		}
	}

	return { kind: "schema", table, sampleLimit: DEFAULT_SCHEMA_SAMPLE_LIMIT };
}

function formatRowCount(count: TableRowCount): string {
	switch (count.kind) {
		case "exact":
			return `${count.rows} rows`;
		case "estimate":
			return `~${count.rows} rows`;
		case "atLeast":
			return `${count.rows}+ rows`;
	}
}

export function renderTableList(tables: SqliteTableSummary[]): string {
	if (tables.length === 0) {
		return "(no tables)";
	}

	return tables
		.map(table => truncateToWidth(replaceTabs(`${table.name} (${formatRowCount(table.count)})`), MAX_RENDER_WIDTH))
		.join("\n");
}

/** "N more rows" for the rows behind `shown`: `N+` for a lower bound, `~N` for an estimate; null when none remain. */
function remainingRows(count: TableRowCount, shown: number): string | null {
	const remaining = count.rows - shown;
	if (remaining <= 0) return null;
	return `${count.kind === "estimate" ? "~" : ""}${remaining}${count.kind === "atLeast" ? "+" : ""} more rows`;
}

export function renderSchema(createSql: string, table: string, sample: SqlitePage): string {
	const schemaLines = replaceTabs(createSql)
		.split("\n")
		.map(line => truncateToWidth(line, MAX_RENDER_WIDTH));
	const parts = [schemaLines.join("\n"), "", "Sample rows:", buildAsciiTable(sample)];
	const remaining = remainingRows(sample.totalCount, sample.rows.length);
	if (remaining) {
		parts.push(`[${remaining}; append :${table}?limit=20&offset=${sample.rows.length} to the database path to continue]`);
	}
	return parts.join("\n");
}

export function renderRow({ columns, rows }: SqliteRows): string {
	if (columns.length === 0) return "(no columns)";
	return columns
		.map((column, index) => truncateToWidth(replaceTabs(`${column}: ${cellText(rows[0]?.[index])}`), MAX_RENDER_WIDTH))
		.join("\n");
}

/** A page of a table, and how to ask for the next one with the same filter and order. */
export function renderPage(page: SqlitePage, request: Extract<SqliteSelector, { kind: "query" }>): string {
	const parts = [buildAsciiTable(page)];
	const nextOffset = request.offset + page.rows.length;
	const remaining = remainingRows(page.totalCount, nextOffset);
	if (remaining) {
		// Not URLSearchParams: it writes spaces as `+`, which `parseSqliteSelector` keeps as a plus.
		const pairs = { limit: request.limit, offset: nextOffset, where: request.where, order: request.order };
		const params = Object.entries(pairs)
			.filter(([, value]) => value !== undefined)
			.map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
			.join("&");
		parts.push(replaceTabs(`[${remaining}; append :${request.table}?${params} to the database path to continue]`));
	}
	return parts.join("\n");
}

export function renderQueryResult(result: SqliteRows & { truncated: boolean }): string {
	const table = buildAsciiTable(result);
	if (!result.truncated) return table;
	return `${table}\n[Output capped at ${result.rows.length} rows; add a LIMIT/OFFSET clause to the query to page through more]`;
}
