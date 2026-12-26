/**
 * What the tools do with a SQLite database: one operation in, plain data out.
 *
 * SQLite runs synchronously and a query cannot be interrupted, so none of this runs in
 * the host. `sqlite-main.ts` runs it in a process of its own, which `sqlite-client.ts`
 * starts and can end. That process has no Bun globals and no native engine, so nothing
 * here may import them; texts are laid out by `sqlite-reader.ts` in the host.
 */
import { Database, type SQLQueryBindings } from "../../shared/bun-sqlite-shim.ts";

export type SqliteSelector =
	| { kind: "list" }
	| { kind: "schema"; table: string; sampleLimit: number }
	| { kind: "row"; table: string; key: string }
	/** `where` is SQL, and must have passed `parseSqliteSelector`. */
	| { kind: "query"; table: string; limit: number; offset: number; order?: string; where?: string }
	| { kind: "raw"; sql: string };

export type SqliteOperation =
	| SqliteSelector
	| { kind: "insert"; table: string; data: Record<string, unknown> }
	| { kind: "update"; table: string; key: string; data: Record<string, unknown> }
	| { kind: "delete"; table: string; key: string };

type SqliteRowLookup = { kind: "pk"; column: string; type: string } | { kind: "rowid" };

/**
 * Row count for a table in the listing.
 * - `exact`: counted in full (the table is small enough to count cheaply).
 * - `estimate`: the planner's `sqlite_stat1` figure; the table is too large to
 *   scan, so this may be stale.
 * - `atLeast`: a lower bound; counting was capped before reaching the end.
 */
export type TableRowCount =
	| { kind: "exact"; rows: number }
	| { kind: "estimate"; rows: number }
	| { kind: "atLeast"; rows: number };

export interface SqliteTableSummary {
	name: string;
	count: TableRowCount;
}

/** A cell as text, cut to more than is ever shown; of a blob only its size. */
export type SqliteCell = string | { blobBytes: number };

export interface SqliteRows {
	columns: string[];
	rows: SqliteCell[][];
}

export interface SqlitePage extends SqliteRows {
	totalCount: TableRowCount;
}

export interface SqliteResults {
	list: SqliteTableSummary[];
	schema: { sql: string; sample: SqlitePage };
	/** Null when no row has the key. */
	row: SqliteRows | null;
	query: SqlitePage;
	raw: SqliteRows & { truncated: boolean };
	insert: null;
	/** Rows changed. */
	update: number;
	delete: number;
}

type SqliteRow = Record<string, unknown>;

interface SqliteMasterRow {
	name: string;
	sql: string | null;
}

interface SqliteCountRow {
	count: number;
}

interface SqliteStat1Row {
	tbl: string;
	stat: string | null;
}

interface SqliteTableInfoRow {
	cid: number;
	name: string;
	type: string;
	notnull: number;
	dflt_value: unknown;
	pk: number;
}

/**
 * Rows read at most to count a table. SQLite has no stored row count, so `COUNT(*)`
 * is a full b-tree scan: many seconds on a multi-GB database. A table past this is
 * reported by the planner's `sqlite_stat1` estimate, or as a lower bound.
 */
const ROW_COUNT_PROBE_CAP = 50_000;

/** Row cap for raw `?q=` SQL — protects against `SELECT *` on multi-million-row tables. */
const MAX_RAW_QUERY_ROWS = 1000;
type SqliteBinding = Exclude<SQLQueryBindings, Record<string, unknown>>;

/** Longest text returned of one cell. A rendered line is far shorter. */
const MAX_CELL_CHARS = 1000;

function toCell(value: unknown): SqliteCell {
	if (value instanceof Uint8Array) return { blobBytes: value.byteLength };
	return value === null ? "NULL" : String(value ?? "").slice(0, MAX_CELL_CHARS);
}

function toRows(columns: string[], rows: SqliteRow[]): SqliteRows {
	return { columns, rows: rows.map(row => columns.map(column => toCell(row[column]))) };
}

function quoteSqliteIdentifier(identifier: string): string {
	return `"${identifier.replaceAll('"', '""')}"`;
}

function getTableMasterRow(db: Database, table: string): SqliteMasterRow {
	const row =
		db
			.prepare<SqliteMasterRow, [string]>(
				"SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name = ?",
			)
			.get(table) ?? null;
	if (!row) {
		throw new Error(`SQLite table '${table}' not found`);
	}
	return row;
}

function getTableInfoRows(db: Database, table: string): SqliteTableInfoRow[] {
	getTableMasterRow(db, table);
	return db.prepare<SqliteTableInfoRow, []>(`PRAGMA table_info(${quoteSqliteIdentifier(table)})`).all();
}

function getTableColumns(db: Database, table: string): string[] {
	return getTableInfoRows(db, table).map(column => column.name);
}

function getPrimaryKeyColumns(db: Database, table: string): SqliteTableInfoRow[] {
	return getTableInfoRows(db, table)
		.filter(column => column.pk > 0)
		.sort((left, right) => left.pk - right.pk);
}

function coerceIntegerKey(key: string, label: string): number | bigint {
	const trimmed = key.trim();
	if (!/^-?\d+$/.test(trimmed)) {
		throw new Error(`${label} must be an integer; got '${key}'`);
	}

	const asNumber = Number.parseInt(trimmed, 10);
	if (Number.isSafeInteger(asNumber)) {
		return asNumber;
	}
	return BigInt(trimmed);
}

function coerceLookupValue(key: string, type: string): SqliteBinding {
	const normalizedType = type.trim().toUpperCase();
	if (normalizedType.includes("INT")) {
		return coerceIntegerKey(key, `Primary key '${key}'`);
	}
	if (normalizedType.includes("REAL") || normalizedType.includes("FLOA") || normalizedType.includes("DOUB")) {
		const parsed = Number(key);
		if (Number.isFinite(parsed)) {
			return parsed;
		}
	}
	return key;
}

function resolveOrderClause(order: string | undefined, columns: string[]): string {
	if (!order) return "";
	const trimmed = order.trim();
	if (!trimmed) return "";

	const separatorIndex = trimmed.lastIndexOf(":");
	const column = separatorIndex === -1 ? trimmed : trimmed.slice(0, separatorIndex);
	const direction =
		separatorIndex === -1
			? "asc"
			: trimmed
					.slice(separatorIndex + 1)
					.trim()
					.toLowerCase();
	if (!columns.includes(column)) {
		throw new Error(`SQLite order column '${column}' not found in table schema`);
	}
	if (direction !== "asc" && direction !== "desc") {
		throw new Error(`SQLite order direction must be 'asc' or 'desc'; got '${direction}'`);
	}
	return ` ORDER BY ${quoteSqliteIdentifier(column)} ${direction.toUpperCase()}`;
}

function normalizeWriteValue(value: unknown, column: string): SqliteBinding {
	if (value === null) return null;
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean" ||
		typeof value === "bigint"
	) {
		return value;
	}
	throw new Error(`SQLite column '${column}' only accepts JSON scalar values or null`);
}

function validateWriteColumns(
	db: Database,
	table: string,
	data: Record<string, unknown>,
): Array<[string, SqliteBinding]> {
	const columns = new Set(getTableColumns(db, table));
	return Object.entries(data).map(([column, value]) => {
		if (!columns.has(column)) {
			throw new Error(`SQLite table '${table}' has no column named '${column}'`);
		}
		return [column, normalizeWriteValue(value, column)];
	});
}

/**
 * Reads the planner's per-table row estimate from `sqlite_stat1` (populated by
 * `ANALYZE`). The first integer of each `stat` string is the number of rows in
 * that index; for a full (non-partial) index it equals the table's row count,
 * so the max across a table's entries is the table estimate. Returns an empty
 * map when the database was never analyzed. One small indexed read — no scan.
 */
function loadRowEstimates(db: Database): Map<string, number> {
	const estimates = new Map<string, number>();
	const hasStat1 = db
		.prepare<Pick<SqliteMasterRow, "name">, []>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'",
		)
		.get();
	if (!hasStat1) return estimates;

	for (const { tbl, stat } of db.prepare<SqliteStat1Row, []>("SELECT tbl, stat FROM sqlite_stat1").all()) {
		if (!stat) continue;
		const rows = Number.parseInt(stat, 10);
		if (!Number.isFinite(rows)) continue;
		const prev = estimates.get(tbl);
		if (prev === undefined || rows > prev) estimates.set(tbl, rows);
	}
	return estimates;
}

/**
 * Counts a table, optionally filtered by a validated `whereClause`, reading at most
 * `cap + 1` rows: exact when at most `cap`, else a lower bound. A filter's `LIMIT` caps
 * matched rows, not visited ones, so a filtered count also requires the table itself to
 * fit under `cap`; otherwise it reports "at least 0" and `queryRows` adds what it saw.
 */
function probeRowCount(db: Database, table: string, cap: number, whereClause = ""): TableRowCount {
	if (whereClause) {
		const estimate = loadRowEstimates(db).get(table);
		if (estimate !== undefined && estimate > cap) return { kind: "atLeast", rows: 0 };
		if (probeRowCount(db, table, cap).kind !== "exact") return { kind: "atLeast", rows: 0 };
	}
	const sql = `SELECT COUNT(*) AS count FROM (SELECT 1 FROM ${quoteSqliteIdentifier(table)}${whereClause} LIMIT ${cap + 1})`;
	const counted = db.prepare<SqliteCountRow, []>(sql).get()?.count ?? 0;
	return counted > cap ? { kind: "atLeast", rows: cap } : { kind: "exact", rows: counted };
}

function listTables(db: Database): SqliteTableSummary[] {
	const cap = ROW_COUNT_PROBE_CAP;
	const names = db
		.prepare<Pick<SqliteMasterRow, "name">, []>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name COLLATE NOCASE",
		)
		.all();
	const estimates = loadRowEstimates(db);

	return names.map(({ name }) => {
		const estimate = estimates.get(name);
		// Trust the planner only when it says the table is too large to count
		// cheaply; otherwise count exactly (bounded), which also corrects a
		// stale-low estimate without ever scanning more than `cap` rows.
		const count: TableRowCount =
			estimate !== undefined && estimate > cap ? { kind: "estimate", rows: estimate } : probeRowCount(db, name, cap);
		return { name, count };
	});
}

function getTableSchema(db: Database, table: string): string {
	const row = getTableMasterRow(db, table);
	if (!row.sql) {
		throw new Error(`SQLite schema for table '${table}' is unavailable`);
	}
	return row.sql;
}

function resolveTableRowLookup(db: Database, table: string): SqliteRowLookup {
	const primaryKeyColumns = getPrimaryKeyColumns(db, table);
	if (primaryKeyColumns.length === 1) {
		const column = primaryKeyColumns[0]!;
		return { kind: "pk", column: column.name, type: column.type };
	}
	if (primaryKeyColumns.length > 1) {
		throw new Error(`SQLite table '${table}' has a composite primary key; use '?where=' instead`);
	}

	const schema = getTableSchema(db, table);
	if (/\bWITHOUT\s+ROWID\b/i.test(schema)) {
		throw new Error(`SQLite table '${table}' does not expose ROWID; use '?where=' instead`);
	}

	return { kind: "rowid" };
}

function queryRows(
	db: Database,
	table: string,
	opts: { limit: number; offset: number; order?: string; where?: string },
): SqlitePage {
	getTableMasterRow(db, table);
	// table_info omits generated columns; use the columns SELECT * actually returns.
	const columns = db.prepare<SqliteRow, []>(`SELECT * FROM ${quoteSqliteIdentifier(table)} LIMIT 0`).columnNames;
	const whereClause = opts.where ? ` WHERE ${opts.where}` : "";
	const orderClause = resolveOrderClause(opts.order, columns);
	const statement = prepareRowQuery<SQLQueryBindings[]>(
		db,
		`SELECT * FROM ${quoteSqliteIdentifier(table)}${whereClause}${orderClause} LIMIT ? OFFSET ?`,
	);
	if (statement.paramsCount !== 2) {
		throw new Error(
			"SQLite where clause changed the expected pagination parameters; use q=SELECT ... for raw SQL",
		);
	}
	// Fetch one row past the page: a page that ends the result set knows its exact total; any
	// other page probes the total with a bounded read, never a full `COUNT(*)`.
	const fetched = statement.all(opts.limit + 1, opts.offset);
	const hasMore = fetched.length > opts.limit;
	const rows = hasMore ? fetched.slice(0, opts.limit) : fetched;
	const shown = opts.offset + rows.length;
	let totalCount: TableRowCount =
		!hasMore && (rows.length > 0 || opts.offset === 0)
			? { kind: "exact", rows: shown }
			: probeRowCount(db, table, ROW_COUNT_PROBE_CAP, whereClause);
	// The extra row proves one more exists; a lower bound the page already reached could
	// not justify a continuation footer, so raise it to that fact.
	if (hasMore && totalCount.kind === "atLeast" && totalCount.rows <= shown) {
		totalCount = { kind: "atLeast", rows: shown + 1 };
	}
	return { ...toRows(columns, rows), totalCount };
}

/** A statement whose rows are shown: integers of any size keep every digit. */
function prepareRowQuery<P extends SQLQueryBindings[]>(db: Database, sql: string) {
	return db.prepare<SqliteRow, P>(sql).safeIntegers(true);
}

function getRowByKey(
	db: Database,
	table: string,
	pk: { column: string; type?: string },
	key: string,
): Record<string, unknown> | null {
	getTableMasterRow(db, table);
	const sql = `SELECT * FROM ${quoteSqliteIdentifier(table)} WHERE ${quoteSqliteIdentifier(pk.column)} = ? LIMIT 1`;
	const binding = coerceLookupValue(key, pk.type ?? "");
	return prepareRowQuery<SQLQueryBindings[]>(db, sql).get(binding);
}

function getRowByRowId(db: Database, table: string, key: string): Record<string, unknown> | null {
	getTableMasterRow(db, table);
	const binding = coerceIntegerKey(key, "SQLite ROWID");
	return prepareRowQuery<SQLQueryBindings[]>(
		db,
		`SELECT * FROM ${quoteSqliteIdentifier(table)} WHERE rowid = ? LIMIT 1`,
	).get(binding);
}

function executeReadQuery(db: Database, sql: string): SqliteRows & { truncated: boolean } {
	const statement = prepareRowQuery<[]>(db, sql);
	if (statement.paramsCount > 0) {
		throw new Error("SQLite raw queries do not support bound parameters");
	}
	const columns = [...statement.columnNames];
	const rows: SqliteRow[] = [];
	let truncated = false;
	for (const row of statement.iterate()) {
		if (rows.length >= MAX_RAW_QUERY_ROWS) {
			truncated = true;
			break;
		}
		rows.push(row);
	}
	return { ...toRows(columns, rows), truncated };
}

function insertRow(db: Database, table: string, data: Record<string, unknown>): void {
	getTableMasterRow(db, table);
	const entries = validateWriteColumns(db, table, data);
	if (entries.length === 0) {
		db.run(`INSERT INTO ${quoteSqliteIdentifier(table)} DEFAULT VALUES`);
		return;
	}

	const columns = entries.map(([column]) => quoteSqliteIdentifier(column)).join(", ");
	const placeholders = entries.map(() => "?").join(", ");
	const bindings = entries.map(([, value]) => value);
	const statement = db.prepare<SqliteRow, SQLQueryBindings[]>(
		`INSERT INTO ${quoteSqliteIdentifier(table)} (${columns}) VALUES (${placeholders})`,
	);
	statement.run(...bindings);
}

function updateRowByKey(
	db: Database,
	table: string,
	pk: { column: string; type?: string },
	key: string,
	data: Record<string, unknown>,
): number {
	getTableMasterRow(db, table);
	const entries = validateWriteColumns(db, table, data);
	if (entries.length === 0) {
		throw new Error("SQLite updates require at least one column value");
	}

	const assignments = entries.map(([column]) => `${quoteSqliteIdentifier(column)} = ?`).join(", ");
	const bindings = entries.map(([, value]) => value);
	bindings.push(coerceLookupValue(key, pk.type ?? ""));
	const statement = db.prepare<SqliteRow, SQLQueryBindings[]>(
		`UPDATE ${quoteSqliteIdentifier(table)} SET ${assignments} WHERE ${quoteSqliteIdentifier(pk.column)} = ?`,
	);
	return statement.run(...bindings).changes;
}

function updateRowByRowId(db: Database, table: string, key: string, data: Record<string, unknown>): number {
	getTableMasterRow(db, table);
	const entries = validateWriteColumns(db, table, data);
	if (entries.length === 0) {
		throw new Error("SQLite updates require at least one column value");
	}

	const assignments = entries.map(([column]) => `${quoteSqliteIdentifier(column)} = ?`).join(", ");
	const bindings = entries.map(([, value]) => value);
	bindings.push(coerceIntegerKey(key, "SQLite ROWID"));
	const statement = db.prepare<SqliteRow, SQLQueryBindings[]>(
		`UPDATE ${quoteSqliteIdentifier(table)} SET ${assignments} WHERE rowid = ?`,
	);
	return statement.run(...bindings).changes;
}

function deleteRowByKey(
	db: Database,
	table: string,
	pk: { column: string; type?: string },
	key: string,
): number {
	getTableMasterRow(db, table);
	const binding = coerceLookupValue(key, pk.type ?? "");
	const statement = db.prepare<SqliteRow, SQLQueryBindings[]>(
		`DELETE FROM ${quoteSqliteIdentifier(table)} WHERE ${quoteSqliteIdentifier(pk.column)} = ?`,
	);
	return statement.run(binding).changes;
}

function deleteRowByRowId(db: Database, table: string, key: string): number {
	getTableMasterRow(db, table);
	const binding = coerceIntegerKey(key, "SQLite ROWID");
	const statement = db.prepare<SqliteRow, SQLQueryBindings[]>(
		`DELETE FROM ${quoteSqliteIdentifier(table)} WHERE rowid = ?`,
	);
	return statement.run(binding).changes;
}

function runOperation(db: Database, operation: SqliteOperation): SqliteResults[SqliteOperation["kind"]] {
	switch (operation.kind) {
		case "list":
			return listTables(db);
		case "schema":
			return {
				sql: getTableSchema(db, operation.table),
				sample: queryRows(db, operation.table, { limit: operation.sampleLimit, offset: 0 }),
			};
		case "query":
			return queryRows(db, operation.table, operation);
		case "raw":
			return executeReadQuery(db, operation.sql);
		case "insert":
			insertRow(db, operation.table, operation.data);
			return null;
		case "row": {
			const { table, key } = operation;
			const lookup = resolveTableRowLookup(db, table);
			const row = lookup.kind === "pk" ? getRowByKey(db, table, lookup, key) : getRowByRowId(db, table, key);
			return row && toRows(Object.keys(row), [row]);
		}
		case "update": {
			const { table, key, data } = operation;
			const lookup = resolveTableRowLookup(db, table);
			return lookup.kind === "pk"
				? updateRowByKey(db, table, lookup, key, data)
				: updateRowByRowId(db, table, key, data);
		}
		case "delete": {
			const { table, key } = operation;
			const lookup = resolveTableRowLookup(db, table);
			return lookup.kind === "pk" ? deleteRowByKey(db, table, lookup, key) : deleteRowByRowId(db, table, key);
		}
	}
}

const WRITES: ReadonlySet<SqliteOperation["kind"]> = new Set(["insert", "update", "delete"]);

/** Open the database at `file`, which must exist, for one operation. */
export function runSqliteOperation(file: string, operation: SqliteOperation): SqliteResults[SqliteOperation["kind"]] {
	const db = new Database(file, WRITES.has(operation.kind) ? { create: false } : { readonly: true });
	try {
		db.run("PRAGMA busy_timeout = 3000");
		return runOperation(db, operation);
	} finally {
		db.close();
	}
}
