/** Line endings of edited text. Copied from upstream `packages/coding-agent/src/edit/normalize.ts`. */

/** Normalize CRLF line endings to LF; a lone CR stays content, as grep and editors count lines. */
export function normalizeToLF(text: string): string {
	return text.indexOf("\r") === -1 ? text : text.replace(/\r\n/g, "\n");
}
