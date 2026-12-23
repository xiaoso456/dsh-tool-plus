/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Drive the native web reader. The Rust `Reader` decides what to request next
 * (site APIs, the page, remote readers, a browser) and turns the answers into
 * Markdown; this module only carries out those requests.
 */
import { Reader, type ReaderHeader, type ReaderOptions, type ReaderOutput, type ReaderResponse } from "@oh-my-pi/pi-natives";
import { ToolAbortError } from "../tools/tool-errors";
import { sharedBrowser } from "./browse";
import { HttpSession } from "./http-session";
import { isPublicUrl } from "./public-host";

export interface ReadUrlOptions extends ReaderOptions {
	timeoutMs: number;
	signal?: AbortSignal;
	/** Render HTML pages in the browser first; other content types still come over HTTP. */
	preferBrowser?: boolean;
	/** Skip a response body based on its MIME type. */
	skipBody?: (mime: string) => boolean;
}

/** Native output with the transport facts blob converters need. */
export interface ReadUrlOutput extends ReaderOutput {
	bytes?: Uint8Array;
	responseHeaders: readonly ReaderHeader[];
	/** Transport failure of the page request, if any. */
	error?: string;
}

export function headerValue(headers: readonly ReaderHeader[], name: string): string | undefined {
	return headers.find(header => header.name.toLowerCase() === name)?.value;
}

function isHtml(response: ReaderResponse): boolean {
	return response.status >= 200 && response.status < 300 && /html/i.test(headerValue(response.headers, "content-type") ?? "");
}

export async function readUrl(url: string, options: ReadUrlOptions): Promise<ReadUrlOutput> {
	const { timeoutMs, signal, preferBrowser, skipBody, ...readerOptions } = options;
	const http = new HttpSession();
	const reader = new Reader(readerOptions);
	let step = reader.open(url);
	let source: ReaderResponse | undefined;
	// A third-party reader is sent the page's address, which a redirect may have moved onto the intranet.
	let mayLeave = isPublicUrl(url);
	while (step.kind !== "done") {
		if (signal?.aborted) throw new ToolAbortError();
		const target = step.url;
		if (!target) throw new Error(`Web reader ${step.kind} step is missing its URL`);
		let response: ReaderResponse;
		if (step.purpose === "remote" && !mayLeave) {
			response = { status: 0, url: target, headers: [], error: "Not sent to a third party: the page is on a private network" };
		} else if (step.kind === "browse") {
			response = await sharedBrowser.load(target, { timeoutMs, signal });
		} else {
			const { method, headers, body, maxBytes, retry } = step;
			response = await http.request({ url: target, method, headers, body, maxBytes, retry, skipBody, timeoutMs, signal });
			if (preferBrowser && step.purpose === "page" && isHtml(response)) {
				const rendered = await sharedBrowser.load(response.url, { timeoutMs, signal });
				if (rendered.status !== 0) response = rendered;
			}
		}
		if (signal?.aborted) throw new ToolAbortError();
		// A remote reply can stand in for the page's content, not its transport metadata; neither can a
		// browser that never loaded the page (status 0), whose failure the reader already notes.
		if (step.purpose !== "remote" && !(step.kind === "browse" && response.status === 0)) {
			source = response;
			mayLeave &&= isPublicUrl(response.url || target);
		}
		step = await reader.resolve(response);
	}
	if (!step.output) throw new Error("Web reader done step is missing its output");
	return {
		...step.output,
		status: step.output.status ?? source?.status,
		truncated: step.output.truncated ?? source?.truncated,
		responseHeaders: source?.headers ?? [],
		error: source?.error,
		bytes: step.output.kind === "blob" ? source?.body : undefined,
	};
}
