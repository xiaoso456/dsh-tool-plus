/**
 * Runs a SQLite operation outside the host. SQLite blocks its thread for as long as a
 * query takes and offers no way to interrupt it; ending a process is the only way to
 * stop one, for a user who cancels and for a query that never finishes.
 *
 * Ending a write is safe: SQLite rolls an unfinished one back when the file is next opened.
 */
import { spawn } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteOperation, SqliteResults } from "./sqlite-operations.ts";
import { ToolAbortError, ToolError, throwIfAborted } from "./tool-errors";

const TIME_LIMIT_MS = 60_000;

/** Beside this module, as a source and as a build. */
const MAIN = fileURLToPath(new URL(`./sqlite-main${path.extname(import.meta.url)}`, import.meta.url));

export async function runSqlite<T extends SqliteOperation>(
	file: string,
	operation: T,
	signal?: AbortSignal,
): Promise<SqliteResults[T["kind"]]> {
	throwIfAborted(signal);
	const child = spawn(process.execPath, [MAIN], {
		// Without it the desktop app's executable would open the app again.
		env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
		stdio: ["ignore", "ignore", "pipe", "ipc"],
		// Keeps what JSON has no form for, such as the `Infinity` JSON5 allows.
		serialization: "advanced",
		windowsHide: true,
		signal,
		timeout: TIME_LIMIT_MS,
		killSignal: "SIGKILL",
	});
	const endWithHost = (): void => void child.kill("SIGKILL");
	process.once("exit", endWithHost);
	let stderr = "";
	child.stderr?.setEncoding("utf8").on("data", (text: string) => (stderr += text));

	return new Promise((resolve, reject) => {
		child.once("message", (reply: { result: SqliteResults[T["kind"]] } | { error: string }) => {
			if ("error" in reply) reject(new ToolError(reply.error));
			else resolve(reply.result);
		});
		child.once("error", error => reject(signal?.aborted ? new ToolAbortError() : new ToolError(error.message)));
		// After a reply this settles nothing.
		child.once("close", code => {
			process.off("exit", endWithHost);
			reject(
				new ToolError(
					child.killed
						? `SQLite did not finish within ${TIME_LIMIT_MS / 1000} seconds and was stopped. Narrow the query down, for example with a filter on an indexed column.`
						: `SQLite ended unexpectedly (exit code ${code}). ${stderr.trim()}`,
				),
			);
		});
		child.send({ file, operation });
	});
}
