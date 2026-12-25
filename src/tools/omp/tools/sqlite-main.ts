/**
 * The process `sqlite-client.ts` starts for one SQLite operation (`lib/sqlite-main.mjs`):
 * takes the request from its parent, answers it, and ends.
 */
import { runSqliteOperation, type SqliteOperation } from "./sqlite-operations.ts";

process.once("message", ({ file, operation }: { file: string; operation: SqliteOperation }) => {
	const reply = (message: object): void => {
		process.send?.(message, () => process.disconnect());
	};
	try {
		reply({ result: runSqliteOperation(file, operation) });
	} catch (error) {
		reply({ error: error instanceof Error ? error.message : String(error) });
	}
});
