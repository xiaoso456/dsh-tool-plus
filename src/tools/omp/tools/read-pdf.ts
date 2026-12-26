/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * `doc.pdf:page3.png` reads page 3 of the PDF as a picture.
 *
 * DSH delta: upstream's last fallback, a page drawn by its own headless
 * Chromium, is left out — it needs upstream's browser tool.
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { type PdfPageImage, renderPdfPage } from "@oh-my-pi/pi-natives";
import { $which, untilAborted, WhichCachePolicy } from "@oh-my-pi/pi-utils";
import { ToolAbortError, ToolError } from "./tool-errors.ts";

const PDF_IMAGE_MEMBER_RE = /^(.*\.pdf):(.*)$/i;
const PDF_PAGE_MEMBER_RE = /^(?:p|page[-_]?)(\d+)(?:[-_].*)?\.png$/i;
const PDF_RENDER_TIMEOUT_MS = 30_000;
const PDF_PAGE_LONG_SIDE = 874;

/** A legacy PDF image-member path interpreted as a page screenshot request. */
export interface PdfImageReadTarget {
	pdfPath: string;
	/** One-indexed page inferred from names such as `p2-img0.png`; defaults to page 1. */
	page: number;
}

/** Parse a former PDF image-member path as a page screenshot request. */
export function splitPdfImageReadPath(readPath: string): PdfImageReadTarget | null {
	const match = PDF_IMAGE_MEMBER_RE.exec(readPath);
	if (!match) return null;
	const page = Number(PDF_PAGE_MEMBER_RE.exec(match[2]!)?.[1] ?? 1);
	return { pdfPath: match[1]!, page: Number.isSafeInteger(page) && page > 0 ? page : 1 };
}

/**
 * Render one PDF page to the PNG file `dest`, its long side {@link PDF_PAGE_LONG_SIDE} pixels.
 *
 * The native addon's built-in rasterizer runs first. Only a document it cannot load or render falls back to an
 * installed `pdftoppm` or `mutool`, whose parsers have the longest track record with damaged and unusual files.
 *
 * @throws ToolError for a page past the end, a timeout, or a document no available backend could render.
 */
export async function renderPdfPageScreenshot(
	absolutePdfPath: string,
	page: number,
	dest: string,
	signal?: AbortSignal,
): Promise<void> {
	let builtinFailure: string;
	try {
		return await renderPdfPageBuiltin(absolutePdfPath, page, dest, signal);
	} catch (error) {
		if (error instanceof ToolError || error instanceof ToolAbortError) throw error;
		builtinFailure = error instanceof Error ? error.message : String(error);
	}
	const rasterizer = findPdfRasterizer();
	if (rasterizer) return await rasterizePdfPage(rasterizer, absolutePdfPath, page, dest, signal);
	throw new ToolError(
		`The built-in renderer could not render PDF page ${page} (${builtinFailure}), and no fallback is available: pdftoppm (poppler-utils) and mutool (mupdf-tools) are not installed. ` +
			"Install poppler-utils (e.g. `apt-get install poppler-utils`) and retry.",
	);
}

/** The native rasterizer's rejection `code` for a page past the end of the document. */
const PDF_PAGE_RANGE_ERROR_CODE = "ERR_PDF_PAGE_RANGE";

/** Rejections other than a page past the end or a timeout pass through for the caller to fall back on. */
async function renderPdfPageBuiltin(
	absolutePdfPath: string,
	page: number,
	dest: string,
	signal?: AbortSignal,
): Promise<void> {
	const timeoutSignal = AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS);
	const renderSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
	let image: PdfPageImage;
	try {
		image = await untilAborted(renderSignal, () => renderPdfPage(absolutePdfPath, page, PDF_PAGE_LONG_SIDE));
	} catch (error) {
		if (signal?.aborted) throw new ToolAbortError();
		if (timeoutSignal.aborted) throw new ToolError(`Timed out rendering PDF page ${page}.`);
		if (error instanceof Error && "code" in error && error.code === PDF_PAGE_RANGE_ERROR_CODE) {
			throw new ToolError(error.message);
		}
		throw error;
	}
	await fs.writeFile(dest, image.png);
}

/** A command-line PDF rasterizer on PATH: poppler's `pdftoppm` or MuPDF's `mutool`. */
interface PdfRasterizer {
	name: "pdftoppm" | "mutool";
	binary: string;
}

/** Looked up fresh on each render, so one installed after a failed render is used on the retry. */
function findPdfRasterizer(): PdfRasterizer | undefined {
	for (const name of ["pdftoppm", "mutool"] as const) {
		const binary = $which(name, { cache: WhichCachePolicy.Fresh });
		if (binary) return { name, binary };
	}
	return undefined;
}

async function rasterizePdfPage(
	{ name, binary }: PdfRasterizer,
	absolutePdfPath: string,
	page: number,
	dest: string,
	signal?: AbortSignal,
): Promise<void> {
	const timeoutSignal = AbortSignal.timeout(PDF_RENDER_TIMEOUT_MS);
	const side = String(PDF_PAGE_LONG_SIDE);
	const pageArg = String(page);
	const args =
		name === "pdftoppm"
			? // It appends `.png` to the name it is given.
				["-f", pageArg, "-l", pageArg, "-png", "-singlefile", "-scale-to", side, absolutePdfPath, dest.replace(/\.png$/, "")]
			: // Without `-f`, `-w` and `-h` bound the page and keep its aspect ratio.
				["draw", "-F", "png", "-o", dest, "-w", side, "-h", side, absolutePdfPath, pageArg];
	const { failed, stderr } = await new Promise<{ failed: string | undefined; stderr: string }>(resolve => {
		execFile(
			binary,
			args,
			{
				signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
				killSignal: "SIGKILL",
				windowsHide: true,
			},
			(error, _stdout, stderr) => resolve({ failed: error ? String(error.code ?? error.message) : undefined, stderr }),
		);
	});
	if (signal?.aborted) throw new ToolAbortError();
	if (timeoutSignal.aborted) throw new ToolError(`Timed out rendering PDF page ${page} with ${name}.`);
	const size = await fs.stat(dest).then(stat => stat.size, () => 0);
	if (failed !== undefined || size === 0) {
		const detail = stderr.trim().slice(-300);
		throw new ToolError(
			`${name} could not render PDF page ${page} (exit ${failed ?? 0})${detail ? `: ${detail}` : "; the page may be past the end of the document."}`,
		);
	}
}
