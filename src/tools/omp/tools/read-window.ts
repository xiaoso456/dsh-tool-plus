/**
 * The lines one `read` of a local file shows: collected within a byte budget,
 * wide ones cut for display. Upstream keeps this inside `read.ts`.
 */
import * as fs from "node:fs/promises";
import { DEFAULT_MAX_BYTES, truncateHeadBytes, truncateLine } from "../session/streaming-output.ts";
import { READ_CHUNK_SIZE } from "./read-format";
import { throwIfAborted } from "./tool-errors.ts";

/** Longest line shown outside `:raw`; the rest of it is cut. */
export const READ_MAX_COLUMNS = 768;

/** Byte value of `\n`, used by the line-counting scans. */
const LF_BYTE = 0x0a;

/**
 * Bytes a page of `lineCount` lines ending at `lastLine` may hold. The page stops at a line
 * boundary there, with an exact `:N` continuation. Row prefixes count as well, so their
 * worst-case width is reserved (at most half the page).
 */
export function pageBudget(lastLine: number, lineCount: number, numbered: boolean): number {
	const prefixWidth = numbered ? String(lastLine).length + 1 : 0;
	return DEFAULT_MAX_BYTES - Math.min(lineCount * prefixWidth, DEFAULT_MAX_BYTES / 2);
}

/** The line window a range read renders, with the budget accounting behind it. */
export interface ReadLineWindow {
	lines: string[];
	totalFileLines: number;
	/** What the lines cost against the budget: their size as shown. */
	collectedBytes: number;
	/** Source size of every selected line, shown or not. */
	selectedBytes: number;
	stoppedByByteLimit: boolean;
	firstLinePreview?: { text: string; bytes: number };
	firstLineByteLength?: number;
	/**
	 * Rows that are only the head of a column-capped line, not the whole source line: index into
	 * `lines` to the source line's byte length.
	 */
	prefixLines?: Map<number, number>;
	/** Whether the fully scanned source ended in a newline. */
	hasTrailingNewline: boolean;
	/** False when `stopScanAfterCollect` cut the scan short — `totalFileLines` is then a lower bound. */
	reachedEof: boolean;
}

/** Whether the last shown line ends in a newline: every line does, except an unterminated final one. */
export function endsTerminated(window: ReadLineWindow, startLine: number): boolean {
	return !window.reachedEof || startLine + window.lines.length < window.totalFileLines || window.hasTrailingNewline;
}

/**
 * Count the lines of a file without materializing it, mirroring
 * `streamLinesFromFile`'s final-line rule: an empty file counts as one line and a
 * missing terminal newline leaves the last line open, while a terminal newline
 * closes it. Only `:-N` reads pay this extra scan; `resolveFileTailSelector` in
 * OMP 18.12.6 avoids it with a seek ring buffer, which needs a streamer that
 * accepts a starting byte offset (not ported yet).
 */
export async function countFileLines(filePath: string, signal?: AbortSignal): Promise<number> {
	const chunk = Buffer.allocUnsafe(READ_CHUNK_SIZE);
	const handle = await fs.open(filePath, "r");
	let newlines = 0;
	let position = 0;
	let lastByte = -1;
	try {
		while (true) {
			throwIfAborted(signal);
			const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
			if (bytesRead === 0) break;
			const view = chunk.subarray(0, bytesRead);
			for (let at = view.indexOf(LF_BYTE); at !== -1; at = view.indexOf(LF_BYTE, at + 1)) {
				newlines++;
			}
			position += bytesRead;
			lastByte = view[bytesRead - 1]!;
		}
	} finally {
		await handle.close();
	}
	return newlines + (position === 0 || lastByte !== LF_BYTE ? 1 : 0);
}

/**
 * Bytes a line costs against the page budget: its column-capped display when a
 * cap applies, so a cut line is charged what the reader sees rather than its
 * source size. `displayColumns` 0 charges source bytes (raw reads).
 */
function lineBudgetBytes(line: string, sourceBytes: number, displayColumns: number): number {
	// UTF-16 length never exceeds the UTF-8 source length, so a line within the cap in bytes is within it in columns.
	if (displayColumns <= 0 || sourceBytes <= displayColumns) return sourceBytes;
	const { text, wasTruncated } = truncateLine(line, displayColumns);
	return wasTruncated ? Buffer.byteLength(text, "utf-8") : sourceBytes;
}

export interface StreamFileLinesOptions {
	stopScanAfterCollect?: boolean;
	/** Column cap the window is displayed under; lines are charged their capped width. 0 charges source bytes. */
	displayColumns?: number;
}

export async function streamLinesFromFile(
	filePath: string,
	startLine: number,
	maxLinesToCollect: number,
	maxBytes: number,
	selectedLineLimit: number | null,
	signal?: AbortSignal,
	options: StreamFileLinesOptions = {},
): Promise<ReadLineWindow> {
	const { stopScanAfterCollect = false, displayColumns = 0 } = options;
	const bufferChunk = Buffer.allocUnsafe(READ_CHUNK_SIZE);
	const collectedLines: string[] = [];
	let lineIndex = 0;
	let collectedBytes = 0;
	let selectedBytes = 0;
	let stoppedByByteLimit = false;
	let doneCollecting = false;
	let reachedEof = true;
	let fileHandle: fs.FileHandle | null = null;
	let currentLineLength = 0;
	/** Copies of the current line's parts from earlier chunks. */
	let currentLineChunks: Buffer[] = [];
	/** The current line's part in this chunk: a view into the reused read buffer, copied only if the line continues. */
	let pendingSegment: Buffer | undefined;
	let sawAnyByte = false;
	let endedWithNewline = false;
	let firstLinePreviewBytes = 0;
	const firstLinePreviewChunks: Buffer[] = [];
	let firstLineByteLength: number | undefined;
	let selectedLinesSeen = 0;
	let captureLine = false;
	let discardLineChunks = false;
	let lineCaptureLimit = 0;
	/** The current line is kept as a head long enough for its column-capped display, not whole. */
	let capturedPrefix = false;
	let prefixLines: Map<number, number> | undefined;

	const setupLineState = () => {
		captureLine = !doneCollecting && lineIndex >= startLine;
		discardLineChunks = !captureLine;
		if (captureLine) {
			const separatorBytes = collectedLines.length > 0 ? 1 : 0;
			lineCaptureLimit = maxBytes - collectedBytes - separatorBytes;
			if (lineCaptureLimit <= 0) {
				discardLineChunks = true;
			} else if (displayColumns > 0) {
				// A head of 3 bytes per UTF-16 unit, plus 3 for a sequence the cut splits, decodes to
				// more than `displayColumns` units identical to the whole line's, so it caps to the same
				// display. Every longer line is cut, so only that head is kept, however much budget remains.
				lineCaptureLimit = 3 * displayColumns + 6;
			}
		} else {
			lineCaptureLimit = 0;
		}
	};

	const decodeLine = (): string => {
		if (currentLineLength === 0) return "";
		if (currentLineChunks.length === 0) return pendingSegment?.toString("utf-8") ?? "";
		if (pendingSegment) currentLineChunks.push(pendingSegment);
		return Buffer.concat(currentLineChunks).toString("utf-8");
	};

	const maybeCapturePreview = (segment: Uint8Array) => {
		if (doneCollecting || lineIndex < startLine || collectedLines.length !== 0) return;
		if (firstLinePreviewBytes >= maxBytes || segment.length === 0) return;
		const remaining = maxBytes - firstLinePreviewBytes;
		const slice = segment.length > remaining ? segment.subarray(0, remaining) : segment;
		if (slice.length === 0) return;
		firstLinePreviewChunks.push(Buffer.from(slice));
		firstLinePreviewBytes += slice.length;
	};

	const appendSegment = (segment: Buffer) => {
		const previousLength = currentLineLength;
		currentLineLength += segment.length;
		maybeCapturePreview(segment);
		if (!captureLine || discardLineChunks || segment.length === 0) return;
		if (currentLineLength <= lineCaptureLimit) {
			pendingSegment = segment;
		} else {
			discardLineChunks = true;
			if (displayColumns > 0) {
				currentLineChunks.push(Buffer.from(segment.subarray(0, lineCaptureLimit - previousLength)));
				capturedPrefix = true;
			}
		}
	};

	const finalizeLine = () => {
		if (lineIndex >= startLine && (selectedLineLimit === null || selectedLinesSeen < selectedLineLimit)) {
			selectedBytes += (selectedLinesSeen > 0 ? 1 : 0) + currentLineLength;
			selectedLinesSeen++;
		}

		if (!doneCollecting && lineIndex >= startLine) {
			firstLineByteLength ??= currentLineLength;
			const separatorBytes = collectedLines.length > 0 ? 1 : 0;
			if (collectedLines.length >= maxLinesToCollect) {
				doneCollecting = true;
			} else {
				// A line kept whole or as a display head is charged its capped display; a dropped one cannot fit.
				const lineText = currentLineLength === 0 || !discardLineChunks || capturedPrefix ? decodeLine() : undefined;
				const lineCost =
					lineText === undefined ? currentLineLength : lineBudgetBytes(lineText, currentLineLength, displayColumns);
				if (lineText === undefined || collectedBytes + separatorBytes + lineCost > maxBytes) {
					stoppedByByteLimit = true;
					doneCollecting = true;
				} else {
					collectedLines.push(lineText);
					collectedBytes += separatorBytes + lineCost;
					if (capturedPrefix) (prefixLines ??= new Map()).set(collectedLines.length - 1, currentLineLength);
					if (collectedLines.length >= maxLinesToCollect) doneCollecting = true;
				}
			}
		}

		lineIndex++;
		currentLineLength = 0;
		currentLineChunks = [];
		pendingSegment = undefined;
		capturedPrefix = false;
		setupLineState();
	};

	setupLineState();

	try {
		fileHandle = await fs.open(filePath, "r");

		while (true) {
			throwIfAborted(signal);
			const { bytesRead } = await fileHandle.read(bufferChunk, 0, bufferChunk.length, null);
			if (bytesRead === 0) break;

			sawAnyByte = true;
			const chunk = bufferChunk.subarray(0, bytesRead);
			endedWithNewline = chunk[bytesRead - 1] === LF_BYTE;

			// Once collection and selected-line accounting are both finished, the
			// remaining scan only computes `totalFileLines` — count newlines with
			// native indexOf instead of the per-byte JS loop (a multi-GB tail
			// otherwise stalls the read for seconds to minutes).
			if (doneCollecting && selectedLineLimit !== null && selectedLinesSeen >= selectedLineLimit) {
				if (stopScanAfterCollect) {
					reachedEof = false;
					break;
				}
				let searchFrom = 0;
				let newlineAt = chunk.indexOf(LF_BYTE);
				while (newlineAt !== -1) {
					lineIndex++;
					searchFrom = newlineAt + 1;
					newlineAt = chunk.indexOf(LF_BYTE, searchFrom);
				}
				if (searchFrom === 0) {
					currentLineLength += chunk.length;
				} else {
					currentLineLength = chunk.length - searchFrom;
				}
				continue;
			}

			let start = 0;
			for (let newlineAt = chunk.indexOf(LF_BYTE); newlineAt !== -1; newlineAt = chunk.indexOf(LF_BYTE, start)) {
				if (newlineAt > start) appendSegment(chunk.subarray(start, newlineAt));
				finalizeLine();
				start = newlineAt + 1;
			}

			if (start < chunk.length) appendSegment(chunk.subarray(start));
			if (pendingSegment) {
				// The line continues into the next read, which reuses the buffer.
				currentLineChunks.push(Buffer.from(pendingSegment));
				pendingSegment = undefined;
			}
		}
	} finally {
		if (fileHandle) {
			await fileHandle.close();
		}
	}

	if (reachedEof && (currentLineLength > 0 || !sawAnyByte)) {
		finalizeLine();
	}

	let firstLinePreview: { text: string; bytes: number } | undefined;
	if (firstLinePreviewBytes > 0) {
		const { text, bytes } = truncateHeadBytes(Buffer.concat(firstLinePreviewChunks, firstLinePreviewBytes), maxBytes);
		firstLinePreview = { text, bytes };
	}

	return {
		lines: collectedLines,
		totalFileLines: lineIndex,
		collectedBytes,
		selectedBytes,
		stoppedByByteLimit,
		firstLinePreview,
		firstLineByteLength,
		prefixLines,
		reachedEof,
		hasTrailingNewline: reachedEof && endedWithNewline,
	};
}

/** The column cuts one read's display applied, for the `:raw` recovery notice and the edit guard. */
export interface ColumnCuts {
	/** Every cut line number. */
	lines: Set<number>;
	/** The first cut line and its source size. */
	first?: { line: number; bytes: number };
}

export function noColumnCuts(): ColumnCuts {
	return { lines: new Set() };
}

function logColumnCut(cuts: ColumnCuts, line: number, bytes: number): void {
	cuts.lines.add(line);
	if (cuts.first === undefined || line < cuts.first.line) cuts.first = { line, bytes };
}

/**
 * `lines` (numbered from `startLine`) as displayed, logging each cut. Column truncation is
 * display-only: `lines` must stay byte-for-byte with the source, so a cut clones the array instead of editing it.
 * `prefixLines` gives a line's source size when only its head was collected.
 */
export function cutDisplayLines(
	cuts: ColumnCuts,
	lines: string[],
	startLine: number,
	prefixLines: Map<number, number> | undefined,
): string[] {
	let cloned: string[] | undefined;
	for (let i = 0; i < lines.length; i++) {
		const { text, wasTruncated } = truncateLine(lines[i], READ_MAX_COLUMNS);
		if (!wasTruncated) continue;
		cloned ??= lines.slice();
		cloned[i] = text;
		logColumnCut(cuts, startLine + i, prefixLines?.get(i) ?? Buffer.byteLength(lines[i], "utf-8"));
	}
	return cloned ?? lines;
}

/** The `lineText` of bracket-context rendering: a displayed line as already cut, any other context line cut here. */
export function blockContextLineText(
	cuts: ColumnCuts,
	displayLineByNumber: ReadonlyMap<number, string>,
): (lineNumber: number, sourceText: string) => string {
	return (lineNumber, sourceText) => {
		const visibleText = displayLineByNumber.get(lineNumber);
		if (visibleText !== undefined) return visibleText;
		const { text, wasTruncated } = truncateLine(sourceText, READ_MAX_COLUMNS);
		if (wasTruncated) logColumnCut(cuts, lineNumber, Buffer.byteLength(sourceText, "utf-8"));
		return text;
	};
}
