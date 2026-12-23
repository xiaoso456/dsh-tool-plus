/**
 * The hashline display format: `[path#TAG]` headers and `N:line` rows.
 *
 * Rendering, tagging and stripping are the native engine's; the row-level
 * helpers it does not expose are upstream's
 * (`packages/coding-agent/src/tools/hashline-format.ts`).
 */
import { hashlineFormatHeader, hashlineFormatNumberedLines, hashlineStripPrefixes } from "@oh-my-pi/pi-natives";

/** Separates the path from the tag inside a section header. */
export const HL_FILE_HASH_SEP = "#";
/** Hex digits in a section tag. */
export const HL_FILE_HASH_LENGTH = 4;

/** `[path#TAG]` section header. */
export function formatHashlineHeader(path: string, tag: string): string {
	return hashlineFormatHeader(path, tag);
}

/** `N:line` rows starting at `startLine` (default 1). */
export function formatNumberedLines(text: string, startLine?: number): string {
	return hashlineFormatNumberedLines(text, startLine);
}

/** One `N:line` row; the native surface only formats whole texts. */
export function formatNumberedLine(lineNumber: number, line: string): string {
	return `${lineNumber}:${line}`;
}

/** Split `text` into addressable rows, without the empty one a trailing newline produces. */
export function splitAddressableFileLines(text: string): string[] {
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

/** Strip `[path#TAG]` / `N:` prefixes from pasted rows. */
export function stripHashlinePrefixes(lines: string[]): string[] {
	return hashlineStripPrefixes(lines);
}

/** Line endings as the engine counts them: all LF. */
export function normalizeToLF(text: string): string {
	return text.replace(/\r\n?/g, "\n");
}
