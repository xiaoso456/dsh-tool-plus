/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * URL reads for `read`, `grep` and `ast_grep`. Pages come out of the native
 * reader as Markdown (`../web/read`); every other body is handed to
 * `./url-payload`. This module picks the reader options from the settings and
 * shapes the text the model sees.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ReaderRemoteBackend } from "@oh-my-pi/pi-natives";
import type { SavedImageRef } from "../../shared/image-bridge.ts";
import type { ToolSession } from "../sdk";
import { DEFAULT_MAX_BYTES, truncateHeadOrFirstLine } from "../session/streaming-output";
import { headerValue, readUrl } from "../web/read";
import type { OutputMeta } from "./output-meta";
import { isRawSelector } from "./read-selector";
import { ToolAbortError, ToolError } from "./tool-errors";
import { toolResult } from "./tool-result";
import { binaryNotice, renderUrlPayload, shouldSkipBody, urlExtension } from "./url-payload";
import { normalizeUrl, parseReadUrlTarget } from "./url-target";
import type { AgentToolResult } from "./tool-types.ts";

const FETCH_DEFAULT_MAX_LINES = 300;

/** Seconds one web request may take: the setting where it is given, within what a waiting model can bear. */
function requestTimeoutSeconds(configured: number): number {
	return configured > 0 ? Math.min(45, Math.max(1, configured)) : 30;
}

export interface ReadUrlToolDetails {
	kind: "url";
	url: string;
	finalUrl: string;
	contentType: string;
	method: string;
	truncated: boolean;
	notes: string[];
	meta?: OutputMeta;
	/** Committed attachment when the URL is an image (`shared/image-bridge.ts`). */
	image?: SavedImageRef;
}

export interface ReadUrlEntry {
	details: ReadUrlToolDetails;
	/** The `URL:` / `Method:` lines `read` shows above the body; empty for a raw page, which is shown as served. */
	header: string;
	/** The body: what `grep` searches and line numbers count. */
	content: string;
}

interface ReadUrlParams {
	path: string;
	raw?: boolean;
}

/** Third-party readers in the order to try them: the preferred one first, Parallel only with a key. */
function remoteReaders(preference: string): ReaderRemoteBackend[] {
	const { PARALLEL_API_KEY, JINA_API_KEY } = process.env;
	const readers: ReaderRemoteBackend[] = [{ kind: "jina", apiKey: JINA_API_KEY }];
	if (PARALLEL_API_KEY) readers.push({ kind: "parallel", apiKey: PARALLEL_API_KEY });
	return readers.sort((a, b) => Number(b.kind === preference) - Number(a.kind === preference));
}

function parseHttpUrl(value: string): URL {
	try {
		return new URL(normalizeUrl(value));
	} catch {
		throw new ToolError(`Invalid URL: ${value}`);
	}
}

/** Fetch and render a URL for a read or search operation. */
export async function fetchReadUrl(
	session: ToolSession,
	params: ReadUrlParams,
	signal?: AbortSignal,
): Promise<ReadUrlEntry> {
	if (signal?.aborted) throw new ToolAbortError();
	const { settings } = session;
	const { raw = false } = params;
	const target = parseHttpUrl(params.path);
	const timeoutMs = requestTimeoutSeconds(settings.get("fetch.timeoutSeconds")) * 1000;
	const preference = settings.get("providers.fetch");
	const githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
	const browser = !raw && settings.get("browser.readerEnabled") !== false;

	const output = await readUrl(target.href, {
		raw,
		sites: !raw,
		browser,
		preferBrowser: browser && preference === "browser",
		// The whole visible page rather than the reader's main-content guess, which drops tables,
		// sidebars and anchored sections the model may have been sent here for.
		...(raw ? {} : { mode: "full" as const, hidden: "reachable" as const }),
		...(raw ? {} : { remote: remoteReaders(preference) }),
		preferRemote: preference === "jina" || preference === "parallel",
		siteCredentials: githubToken ? [{ site: "github", token: githubToken }] : [],
		siteSettings: [{ key: "providers.fetch", value: preference }],
		timeoutMs,
		signal,
		skipBody: shouldSkipBody,
	});

	const finalUrl = output.url || target.href;
	const notes = [...output.notes];
	const declaredType = output.mime ?? output.contentType ?? headerValue(output.responseHeaders, "content-type") ?? "";
	const mime = declaredType.split(";", 1)[0].trim().toLowerCase();
	const entry = (
		method: string,
		content: string,
		extra: { contentType?: string; image?: SavedImageRef } = {},
	): ReadUrlEntry => {
		if (output.truncated) notes.push("The response body exceeded the download limit; content is incomplete");
		const { contentType = mime || "unknown", image } = extra;
		const header = [`URL: ${finalUrl}`, `Content-Type: ${contentType}`, `Method: ${method}`];
		if (notes.length > 0) header.push(`Notes: ${notes.join("; ")}`);
		return {
			details: {
				kind: "url",
				url: target.href,
				finalUrl,
				contentType,
				method,
				truncated: output.truncated === true,
				notes,
				...(image ? { image } : {}),
			},
			// An empty raw page keeps the header, or the result would be blank.
			header: method === "raw" && content !== "" ? "" : `${header.join("\n")}\n\n---\n\n`,
			content,
		};
	};

	if (output.kind === "blob") {
		const { bytes } = output;
		if (!bytes || output.truncated || shouldSkipBody(mime)) return entry("binary", binaryNotice(finalUrl, mime));
		const disposition = headerValue(output.responseHeaders, "content-disposition");
		const extension = urlExtension(finalUrl, disposition) || output.extension || "";
		const rendered = await renderUrlPayload(
			{ url: finalUrl, bytes, mime, extension },
			{ session, timeoutMs, signal },
		);
		notes.push(...rendered.notes);
		return entry(rendered.method, rendered.content, { contentType: rendered.contentType, image: rendered.attachment });
	}
	if (output.status === 204) {
		notes.push("HTTP 204 No Content");
		return entry("no-content", "");
	}
	const wall = output.verdict === "wall";
	if (output.kind === "failed" || (wall && !raw)) {
		// The reader's notes name the HTTP status and the wall; the transport cause is ours to add.
		if (output.error && !notes.some(note => note.includes(output.error!))) notes.push(`Cause: ${output.error}`);
		const status = output.status ?? 0;
		return entry(wall && status >= 200 && status < 300 ? "blocked" : "failed", "");
	}
	const content = output.content ?? "";
	return raw ? entry("raw", content) : entry(output.strategy ?? "reader", content.replace(/\n{3,}/g, "\n\n").trim());
}

/**
 * Write the rendered body of a URL target to a local file, for tools that search
 * the filesystem. Undefined when `target` is not a URL.
 */
export async function materializeUrlTarget(
	session: ToolSession,
	target: string,
	signal?: AbortSignal,
): Promise<string | undefined> {
	const parsed = parseReadUrlTarget(target);
	if (!parsed) return undefined;
	if (!session.settings.get("fetch.enabled")) throw new ToolError("URL reads are disabled by settings.");
	const root = session.getArtifactsDir?.();
	if (!root) throw new ToolError("Cannot search URL output because this session has nowhere to store it.");
	const raw = isRawSelector(parsed.sel);
	const { content, details } = await fetchReadUrl(session, { path: parsed.path, raw }, signal);
	// An error page or a blocked fetch has nothing to search; "no matches" would hide why.
	if (details.method === "failed" || details.method === "blocked") {
		throw new ToolError(`Cannot search ${target}: ${details.notes.join("; ") || "the fetch failed"}`);
	}
	const dir = path.join(root, "url-search");
	await fs.mkdir(dir, { recursive: true });
	const hash = Bun.hash(`${details.finalUrl}\n${content}`).toString(36);
	const extension = urlExtension(details.finalUrl);
	const file = path.join(dir, `${hash}${/^\.[a-z0-9][a-z0-9+.-]{0,15}$/.test(extension) ? extension : ".txt"}`);
	// Searches that run side by side share this file. It is named by its content and
	// moved into place whole, so none of them can find it empty or half written.
	const partial = `${file}.${randomUUID()}`;
	await fs.writeFile(partial, content);
	await fs.rename(partial, file).catch(async error => {
		await fs.rm(partial, { force: true });
		// Windows refuses to replace a file another search has open; that one has the same content.
		if (!existsSync(file)) throw error;
	});
	return file;
}

export async function executeReadUrl(
	session: ToolSession,
	params: ReadUrlParams,
	signal?: AbortSignal,
): Promise<AgentToolResult<ReadUrlToolDetails>> {
	return readUrlEntryResult(session, await fetchReadUrl(session, params, signal));
}

/** Whether nothing was fetched: the page failed, or a wall stood in for it. */
export function isFailedReadUrlMethod(method: string): boolean {
	return method === "failed" || method === "blocked";
}

/** Whether an entry has a body, rather than only a header saying why not. */
export function hasUrlContent({ content, details }: ReadUrlEntry): boolean {
	return content !== "" && !isFailedReadUrlMethod(details.method);
}

/** The first page of a fetched entry, as `read` returns it without a line selector. */
export function readUrlEntryResult(session: ToolSession, entry: ReadUrlEntry): AgentToolResult<ReadUrlToolDetails> {
	const truncation = truncateHeadOrFirstLine(entry.content, {
		maxBytes: DEFAULT_MAX_BYTES,
		// DSH 偏差（拍板 2026-11-22）：上游写死 300；这里跟随 read.defaultLimit（默认值同为 300），
		// 同一个设置键在本地文件与 URL 上行为一致。
		maxLines: session.settings.get("read.defaultLimit") ?? FETCH_DEFAULT_MAX_LINES,
	});
	const details = { ...entry.details, truncated: entry.details.truncated || truncation.truncated === true };
	const builder = toolResult(details)
		.content([{ type: "text", text: entry.header + (truncation.truncated ? truncation.content : entry.content) }])
		.sourceUrl(details.finalUrl);
	if (truncation.truncated) builder.truncation(truncation, { direction: "head" });
	return builder.done();
}
