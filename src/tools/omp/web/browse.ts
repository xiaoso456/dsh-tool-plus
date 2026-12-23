/**
 * Headless-browser transport for the native web reader: run a page's JavaScript
 * and hand back the resulting DOM. Selection and Markdown rendering stay in the
 * reader, so this module knows nothing about content.
 *
 * One browser is launched on first use, shared by later loads, and closed after
 * {@link IDLE_CLOSE_MS} without one. Loads run one at a time. Nothing is ever
 * downloaded: without Chrome, Edge or Chromium on the machine a load fails and
 * the reader falls back to what it already has.
 *
 * Differences from upstream `web/browse.ts`: upstream drives its browser tool's
 * page pool, stealth patches and search-provider hooks, none of which exist here.
 */
import type { ReaderResponse } from "@oh-my-pi/pi-natives";
import { errorMessage } from "@oh-my-pi/pi-utils";
import type { Browser } from "puppeteer-core";
import { ensureChromiumExecutable } from "../browser/launch";

const IDLE_CLOSE_MS = 60_000;
/** After DOMContentLoaded, wait for this much network silence… */
const SETTLE_IDLE_MS = 500;
/** …but no longer than this: analytics and streaming requests never go quiet. */
const SETTLE_MAX_MS = 2_000;

export class HeadlessBrowser {
	#browser: Promise<Browser> | undefined;
	#idleTimer: ReturnType<typeof setTimeout> | undefined;
	#queue: Promise<unknown> = Promise.resolve();

	/** Load `url` and return its DOM as an HTML response; failures use status 0. */
	load(url: string, options: { timeoutMs: number; signal?: AbortSignal }): Promise<ReaderResponse> {
		const result = this.#queue.then(() => this.#load(url, options));
		this.#queue = result;
		return result;
	}

	async close(): Promise<void> {
		clearTimeout(this.#idleTimer);
		const pending = this.#browser;
		this.#browser = undefined;
		const browser = await pending?.catch(() => undefined);
		await browser?.close().catch(() => {});
	}

	async #load(
		url: string,
		{ timeoutMs, signal }: { timeoutMs: number; signal?: AbortSignal },
	): Promise<ReaderResponse> {
		clearTimeout(this.#idleTimer);
		try {
			signal?.throwIfAborted();
			const browser = await this.#connected();
			const page = await browser.newPage();
			const closePage = () => void page.close().catch(() => {});
			signal?.addEventListener("abort", closePage, { once: true });
			try {
				const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
				await page.waitForNetworkIdle({ idleTime: SETTLE_IDLE_MS, timeout: SETTLE_MAX_MS }).catch(() => {});
				return {
					status: response?.status() ?? 200,
					url: page.url(),
					headers: [{ name: "content-type", value: "text/html; charset=utf-8" }],
					body: Buffer.from(await page.content()),
				};
			} finally {
				signal?.removeEventListener("abort", closePage);
				closePage();
			}
		} catch (error) {
			return { status: 0, url, headers: [], error: errorMessage(error) };
		} finally {
			this.#idleTimer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
			this.#idleTimer.unref();
		}
	}

	async #connected(): Promise<Browser> {
		const current = await this.#browser?.catch(() => undefined);
		if (current?.connected) return current;
		this.#browser = this.#launch();
		return this.#browser;
	}

	async #launch(): Promise<Browser> {
		const executablePath = await ensureChromiumExecutable();
		if (!executablePath) throw new Error("No Chrome, Edge or Chromium was found on this machine");
		const { default: puppeteer } = await import("puppeteer-core");
		return puppeteer.launch({
			executablePath,
			headless: true,
			args: [
				"--no-sandbox",
				"--disable-setuid-sandbox",
				"--disable-blink-features=AutomationControlled",
				"--disable-dev-shm-usage",
			],
		});
	}
}

/** The browser every URL read shares. */
export const sharedBrowser = new HeadlessBrowser();
