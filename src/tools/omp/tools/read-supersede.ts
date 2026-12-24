import type { ReadToolDetails } from "./read.ts";

/**
 * Whether a successful `read` result shows its whole file, so that it may replace earlier range reads of it.
 * Needs positive proof: a scanned line count or a returned image, with no summary, truncation, or column cap.
 */
export function isCompleteReadResult(details: ReadToolDetails): boolean {
	if (details.summary || details.truncation?.truncated) return false;
	if (details.meta?.truncation || details.meta?.limits?.columnTruncated) return false;
	return details.totalLines !== undefined || details.image !== undefined;
}
