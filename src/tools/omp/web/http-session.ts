/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * HTTP transport for the native web reader: manual redirects, a cookie jar that
 * lives as long as the session, one bounded retry and a byte cap.
 *
 * Differences from upstream `web/http-session.ts`: `Set-Cookie` is parsed here
 * because Node has no `Bun.Cookie`, streamed uploads are gone (the reader only
 * sends buffers), and zstd is not advertised because Node's fetch cannot
 * decode it on every supported version.
 */
import * as net from "node:net";
import type { ReaderHeader, ReaderResponse } from "@oh-my-pi/pi-natives";
import { errorMessage } from "@oh-my-pi/pi-utils";
import { readBoundedBody } from "@oh-my-pi/pi-utils/bounded-json";
import { sleepLong } from "@oh-my-pi/pi-utils/async";

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 10;
const ACCEPT_ENCODING = "gzip, deflate, br";
const MAX_RETRY_AFTER_MS = 10_000;
const DEFAULT_RETRY_AFTER_MS = 1_000;
/** A transient failure is retried quickly or not at all: the reader has other sources to try. */
const MAX_TRANSIENT_DELAY_MS = 2_000;
const DEFAULT_TRANSIENT_DELAY_MS = 500;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BODY_HEADERS = ["content-encoding", "content-language", "content-length", "content-location", "content-type"];
const ORIGIN_HEADERS = ["authorization", "cookie", "host", "proxy-authorization", "referer"];

export interface HttpRequest {
	url: string;
	method?: string;
	headers?: ReaderHeader[];
	body?: Buffer;
	maxBytes?: number;
	/** Skip a final response body based on its lowercased MIME type, without parameters. */
	skipBody?: (mime: string) => boolean;
	/**
	 * Responses retried once: `rate-limit` (default) waits out a 429's Retry-After, at most 10 s;
	 * `transient` also retries 408 and 5xx after at most 2 s and returns a response asking for
	 * longer as is; `none` never retries.
	 */
	retry?: "none" | "rate-limit" | "transient";
	timeoutMs: number;
	signal?: AbortSignal;
}

interface StoredCookie {
	name: string;
	value: string;
	domain: string;
	hostOnly: boolean;
	path: string;
	secure: boolean;
	expires: number;
}

function httpUrl(input: string, base?: URL): URL {
	const url = new URL(input, base);
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Expected an HTTP(S) URL");
	if (url.username || url.password) throw new Error("Credentials in URLs are not permitted");
	return url;
}

function domainMatches(host: string, domain: string): boolean {
	return host === domain || (host.endsWith(`.${domain}`) && net.isIP(host) === 0);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
	return (
		requestPath === cookiePath ||
		(requestPath.startsWith(cookiePath) && (cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/"))
	);
}

/** Parse one `Set-Cookie` header against the URL that sent it; null when it must be ignored. */
function parseSetCookie(header: string, url: URL): StoredCookie | null {
	const [pair = "", ...attributes] = header.split(";");
	const equals = pair.indexOf("=");
	const name = pair.slice(0, equals).trim();
	if (equals <= 0 || !name) return null;
	const attribute = new Map(
		attributes.map(part => {
			const at = part.indexOf("=");
			const key = (at === -1 ? part : part.slice(0, at)).trim().toLowerCase();
			return [key, at === -1 ? "" : part.slice(at + 1).trim()] as const;
		}),
	);
	const secure = attribute.has("secure");
	if (secure && url.protocol !== "https:") return null;
	const declaredDomain = attribute.get("domain")?.toLowerCase().replace(/^\./, "");
	const domain = declaredDomain || url.hostname;
	if (!domainMatches(url.hostname, domain)) return null;
	const declaredPath = attribute.get("path");
	const maxAge = Number(attribute.get("max-age") || Number.NaN);
	const expiresAt = Date.parse(attribute.get("expires") ?? "");
	return {
		name,
		value: pair.slice(equals + 1).trim(),
		domain,
		hostOnly: !declaredDomain,
		path: declaredPath?.startsWith("/")
			? declaredPath
			: url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/",
		secure,
		expires: Number.isFinite(maxAge)
			? Date.now() + maxAge * 1000
			: Number.isNaN(expiresAt)
				? Number.POSITIVE_INFINITY
				: expiresAt,
	};
}

/** Retry-After as a non-negative delay, or undefined when absent or unreadable. */
function retryAfterMs(value: string | null): number | undefined {
	if (!value) return undefined;
	const seconds = Number(value);
	const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
	return Number.isNaN(ms) ? undefined : Math.max(0, ms);
}

/** Delay before retrying `response` under `retry`, or undefined when it is returned as is. */
function retryDelayMs(retry: NonNullable<HttpRequest["retry"]>, response: Response): number | undefined {
	const { status } = response;
	if (retry === "none") return undefined;
	const hint = retryAfterMs(response.headers.get("retry-after"));
	if (retry === "rate-limit") {
		return status === 429 ? Math.min(hint ?? DEFAULT_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS) : undefined;
	}
	if (status !== 408 && status !== 429 && status < 500) return undefined;
	if (hint !== undefined && hint > MAX_TRANSIENT_DELAY_MS) return undefined;
	return hint ?? DEFAULT_TRANSIENT_DELAY_MS;
}

function discard(response: Response): void {
	void response.body?.cancel().catch(() => {});
}

/** `fetch failed` hides the reason (DNS, TLS, refused) in `cause`; surface it. */
function transportError(error: unknown): string {
	const cause = error instanceof Error ? error.cause : undefined;
	return cause === undefined ? errorMessage(error) : `${errorMessage(error)}: ${errorMessage(cause)}`;
}

export class HttpSession {
	readonly #cookies = new Map<string, StoredCookie>();

	#storeCookies(url: URL, headers: readonly string[]): void {
		for (const header of headers) {
			const cookie = parseSetCookie(header, url);
			if (!cookie) continue;
			const key = `${cookie.hostOnly}\t${cookie.domain}\t${cookie.path}\t${cookie.name}`;
			if (cookie.expires <= Date.now()) this.#cookies.delete(key);
			else this.#cookies.set(key, cookie);
		}
	}

	#cookieHeader(url: URL): string {
		return [...this.#cookies.values()]
			.filter(
				cookie =>
					cookie.expires > Date.now() &&
					(!cookie.secure || url.protocol === "https:") &&
					(cookie.hostOnly ? url.hostname === cookie.domain : domainMatches(url.hostname, cookie.domain)) &&
					pathMatches(url.pathname, cookie.path),
			)
			.sort((a, b) => b.path.length - a.path.length)
			.map(({ name, value }) => `${name}=${value}`)
			.join("; ");
	}

	/** Follow validated redirects and read at most `maxBytes`; transport failures use status 0. */
	async request(request: HttpRequest): Promise<ReaderResponse> {
		const deadline = AbortSignal.timeout(request.timeoutMs);
		const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
		let currentUrl = request.url;
		try {
			let url = httpUrl(currentUrl);
			let method = request.method?.toUpperCase() ?? "GET";
			let body = request.body;
			const headers = new Headers(request.headers?.map(({ name, value }) => [name, value]));
			if (!headers.has("accept-encoding")) headers.set("accept-encoding", ACCEPT_ENCODING);
			let redirects = 0;
			let retried = false;

			for (;;) {
				currentUrl = url.href;
				const hopHeaders = new Headers(headers);
				const cookies = this.#cookieHeader(url);
				if (cookies) {
					const explicit = hopHeaders.get("cookie");
					hopHeaders.set("cookie", explicit ? `${explicit}; ${cookies}` : cookies);
				}
				const response = await fetch(currentUrl, {
					method,
					body: body ? new Uint8Array(body) : undefined,
					headers: hopHeaders,
					redirect: "manual",
					signal,
				});
				const setCookies = response.headers.getSetCookie();
				this.#storeCookies(url, setCookies);

				if (REDIRECT_STATUSES.has(response.status)) {
					discard(response);
					if (redirects++ === MAX_REDIRECTS) throw new Error("Too many HTTP redirects");
					const location = response.headers.get("location");
					if (!location) throw new Error("HTTP redirect has no Location");
					const next = httpUrl(location, url);
					if (url.protocol === "https:" && next.protocol === "http:") {
						throw new Error("Refusing HTTPS to HTTP redirect");
					}
					const crossOrigin = url.origin !== next.origin;
					if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
						body = undefined;
						method = "GET";
						for (const name of BODY_HEADERS) headers.delete(name);
					} else if (crossOrigin && (body || (method !== "GET" && method !== "HEAD"))) {
						throw new Error(`Refusing to forward ${method} on a cross-origin redirect`);
					}
					if (crossOrigin) for (const name of ORIGIN_HEADERS) headers.delete(name);
					url = next;
					continue;
				}

				const delayMs = retried ? undefined : retryDelayMs(request.retry ?? "rate-limit", response);
				if (delayMs !== undefined) {
					retried = true;
					discard(response);
					await sleepLong(delayMs, signal);
					continue;
				}

				const result: ReaderResponse = {
					status: response.status,
					url: currentUrl,
					headers: [...response.headers].map(([name, value]) => ({ name, value })),
					truncated: false,
				};
				const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
				if (request.skipBody?.(mime)) {
					discard(response);
					return { ...result, body: Buffer.alloc(0) };
				}
				const read = await readBoundedBody(response, request.maxBytes ?? DEFAULT_MAX_BYTES, { signal });
				if (!read) return result;
				const { bytes, truncated } = read;
				return { ...result, body: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), truncated };
			}
		} catch (error) {
			return {
				status: 0,
				url: currentUrl,
				headers: [],
				error: transportError(signal.aborted ? signal.reason : error),
			};
		}
	}
}
