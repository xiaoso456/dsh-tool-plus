/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/** URL targets of `read`, `grep` and `ast_grep`: the address and its trailing selector. */
import { isReadableUrlPath, type LineRange, parseLineRanges, parseTailCount } from "./path-utils";
import type { ParsedSelector } from "./read-selector";
import { ToolError } from "./tool-errors";

/**
 * Repair a URL whose scheme `//` collapsed to a single `/`. Node's `path.normalize`/
 * `path.resolve` collapse `//` → `/`, so any URL routed through path normalization arrives
 * as `https:/host/x` instead of `https://host/x`. No local filesystem path begins with
 * `http:/` or `https:/`, so repairing the scheme back to `//` is unambiguous.
 */
function repairCollapsedScheme(value: string): string {
	const m = value.match(/^(https?):\/(?!\/)/i);
	return m ? `${m[1]}://${value.slice(m[0].length)}` : value;
}

/**
 * Normalize URL (repair a collapsed scheme, then add a scheme if one is missing).
 */
export function normalizeUrl(url: string): string {
	url = repairCollapsedScheme(url);
	if (!url.match(/^https?:\/\//i)) {
		return `https://${url}`;
	}
	return url;
}

// URL line selectors mirror the file form: `:50`, `:50-100`, `:50+150`, `:5-10,20-30`, `:raw`,
// or `:raw:N-M` / `:N-M:raw` to combine raw mode with a range. If a URL would otherwise look
// like `host:port`, add a trailing slash before the selector (e.g. `https://example.com/:80`
// to read line 80 of the document at `https://example.com/`).

/** A readable external URL split from its trailing read selector. */
export interface ParsedReadUrlTarget {
	path: string;
	sel: ParsedSelector;
}

/** Recognize a single selector token (`raw`, a line-range list, or `:-N`). */
function isUrlSelectorToken(token: string): boolean {
	const lower = token.toLowerCase();
	if (lower === "raw") return true;
	try {
		if (parseLineRanges(token) !== null) return true;
		return parseTailCount(token) !== null;
	} catch {
		// `parseLineRanges`/`parseTailCount` throw `ToolError` for malformed selectors (e.g.
		// `5+0`, `-0`). Only treat the token as a selector when it parses cleanly so URL
		// ports like `:80` keep flowing through to the URL path.
		return false;
	}
}

/**
 * Split a URL from its trailing read selector, mirroring OMP 18.12.6
 * `fetch.ts::parseReadUrlTarget`: the result carries the SAME {@link ParsedSelector}
 * the file path uses, so `read` applies `lines`/`tail` through one shared code path
 * (`buildInMemorySelectorResult`). `raw` is decided up front and pinned into the
 * selector, and a bare `N` beside `:raw` means that one line (not "N onward").
 */
export function parseReadUrlTarget(readPath: string): ParsedReadUrlTarget | null {
	const repaired = repairCollapsedScheme(readPath);
	const embedded = tryExtractEmbeddedUrlSelector(repaired);
	const urlPath = embedded?.path ?? repaired;
	if (!isReadableUrlPath(urlPath)) {
		return null;
	}

	const tokens = embedded?.sels ?? [];
	const raw = tokens.some(token => token.toLowerCase() === "raw");
	let ranges: [LineRange, ...LineRange[]] | undefined;
	let tail: number | undefined;
	for (const token of tokens) {
		if (token.toLowerCase() === "raw") continue;
		if (ranges !== undefined || tail !== undefined) {
			// Two selector groups on the same URL (`…:5-10:20-30`) — combine with commas instead.
			throw new ToolError(
				`URL selector has multiple range groups; combine them with commas (e.g. \`:5-10,20-30\`).`,
			);
		}
		ranges = parseLineRanges(token, raw ? "single" : "onward") ?? undefined;
		if (ranges !== undefined) continue;
		const count = parseTailCount(token);
		if (count === null) {
			// Shouldn't happen — isUrlSelectorToken vetted it. Belt-and-suspenders.
			throw new ToolError(`Invalid URL line selector: ${token}`);
		}
		tail = count;
	}

	const sel: ParsedSelector = ranges
		? { kind: "lines", ranges, raw }
		: tail !== undefined
			? { kind: "tail", count: tail, raw }
			: raw
				? { kind: "raw" }
				: { kind: "none" };
	return { path: urlPath, sel };
}

/**
 * Peel one or more selector tokens off the right of a URL string. Walks back through
 * trailing `:tok` segments while each token (a) looks like a selector and (b) leaves
 * behind a string that still parses as a URL. Returns selectors left-to-right so callers
 * can apply them in source order.
 */
function tryExtractEmbeddedUrlSelector(readPath: string): { path: string; sels: string[] } | null {
	let basePath = readPath;
	const sels: string[] = [];
	while (true) {
		const lastColonIndex = basePath.lastIndexOf(":");
		if (lastColonIndex <= 0) break;

		const candidate = basePath.slice(lastColonIndex + 1);
		const remainder = basePath.slice(0, lastColonIndex);
		if (!isReadableUrlPath(remainder)) break;
		if (!isUrlSelectorToken(candidate)) break;

		try {
			new URL(
				remainder.startsWith("http://") || remainder.startsWith("https://") ? remainder : `https://${remainder}`,
			);
		} catch {
			break;
		}

		sels.unshift(candidate);
		basePath = remainder;
	}
	if (sels.length === 0) return null;
	return { path: basePath, sels };
}
