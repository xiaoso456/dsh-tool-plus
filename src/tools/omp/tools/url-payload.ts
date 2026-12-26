/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Turn a downloaded URL body that is not a page into something the model can
 * use: an image through the DSH attachment bridge, a converted document, a
 * notebook, a SQLite table list, an archive listing, or else a one-line notice.
 */
import { type ArchiveFormat, listArchiveRoot, sniffArchiveFormat } from "@oh-my-pi/pi-utils/ar";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { notebookToEditableText } from "@oh-my-pi/pi-natives";
import { errorMessage, ptree } from "@oh-my-pi/pi-utils";
import {
	formatImageEnvelope,
	formatImageUnsupportedNote,
	imageByteCap,
	type ImageMediaType,
	type SavedImageRef,
	saveImageViaBridge,
} from "../../shared/image-bridge.ts";
import type { ToolSession } from "../sdk";
import { formatDimensionNote, type ResizedImage, resizeImage } from "../utils/image-resize";
import { CONVERTIBLE_EXTENSIONS, convertBufferWithMarkit } from "../utils/markit";
import { applyListLimit } from "./list-limit";
import { formatBytes } from "./render-utils";
import { runSqlite } from "./sqlite-client.ts";
import { looksLikeSqlite, renderTableList } from "./sqlite-reader";

// One MIME per markit converter (pdf, docx, pptx, xlsx, epub). Legacy `application/msword`,
// `application/vnd.ms-*` and `application/rtf` are intentionally absent: markit has no converter for them.
const CONVERTIBLE_MIME_EXTENSIONS: ReadonlyMap<string, string> = new Map([
	["application/pdf", ".pdf"],
	["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"],
	["application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"],
	["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
	["application/epub+zip", ".epub"],
]);
const SQLITE_MIMES = new Set([
	"application/vnd.sqlite3",
	"application/x-sqlite3",
	"application/sqlite3",
	"application/sqlite",
]);
const SQLITE_EXTENSIONS = new Set([".sqlite", ".sqlite3", ".db", ".db3"]);
/** Archive formats by the MIME types and extensions that hint them, in match priority. */
const ARCHIVE_FORMAT_HINTS: readonly [ArchiveFormat, readonly string[]][] = [
	["zip", [".zip", "application/zip", "application/x-zip-compressed"]],
	["tar", [".tar", "application/x-tar", "application/tar"]],
	["tar.gz", [".tar.gz", ".tgz", ".gz", "application/gzip", "application/x-gzip"]],
];
const IMAGE_MIME_BY_EXTENSION = new Map<string, ImageMediaType>([
	[".png", "image/png"],
	[".jpg", "image/jpeg"],
	[".jpeg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
]);
const INLINE_IMAGE_MIMES: ReadonlySet<string> = new Set(IMAGE_MIME_BY_EXTENSION.values());
const UNTYPED_MIMES = new Set(["", "application/octet-stream", "binary/octet-stream", "unknown"]);
const MAX_INLINE_IMAGE_SOURCE_BYTES = 20 * 1024 * 1024;
const MAX_INLINE_IMAGE_OUTPUT_BYTES = 300 * 1024;
const LIST_LIMIT = 500;
/** markit output shorter than this is a failed extraction, not a document. */
const MIN_CONVERTED_CHARS = 50;

/** A downloaded body with the facts that decide how to show it. */
export interface UrlPayload {
	url: string;
	bytes: Uint8Array;
	mime: string;
	/** Lowercase extension with its dot, or empty. */
	extension: string;
}

/** What a payload became. `method` names the renderer, as in the `Method:` header line. */
export interface RenderedPayload {
	contentType: string;
	method: string;
	content: string;
	notes: string[];
	attachment?: SavedImageRef;
}

export interface PayloadContext {
	session: Pick<ToolSession, "settings" | "imageBridge">;
	timeoutMs: number;
	signal?: AbortSignal;
}

function filenameExtension(filename: string): string {
	const lower = filename.toLowerCase();
	if (lower.endsWith(".tar.gz")) return ".tar.gz";
	// An RFC 2047 encoded-word filename (`=?utf-8?Q?report.pdf?=`) ends in `?=`, not in its extension.
	const extension = path.extname(lower.endsWith("?=") ? lower.slice(0, -2) : lower);
	return /^\.[a-z0-9]+$/.test(extension) ? extension : "";
}

/** Extension from the Content-Disposition filename, else from the URL path. */
export function urlExtension(url: string, contentDisposition?: string): string {
	const filename = contentDisposition?.match(/filename[*]?=["']?([^"';\n]+)/i)?.[1];
	return (filename && filenameExtension(filename)) || filenameExtension(new URL(url).pathname);
}

/** Audio and video have no converter; report their MIME without downloading the body. */
export function shouldSkipBody(mime: string): boolean {
	return mime.startsWith("audio/") || mime.startsWith("video/");
}

export function binaryNotice(url: string, mime: string, byteLength?: number): string {
	const size = byteLength === undefined ? "unknown size" : formatBytes(byteLength);
	return `[Binary content: ${mime || "application/octet-stream"}, ${size}] ${url}`;
}

function imageMime({ mime, extension }: UrlPayload): string | undefined {
	if (mime.startsWith("image/")) return mime;
	return UNTYPED_MIMES.has(mime) ? IMAGE_MIME_BY_EXTENSION.get(extension) : undefined;
}

export async function renderUrlPayload(payload: UrlPayload, ctx: PayloadContext): Promise<RenderedPayload> {
	const image = imageMime(payload);
	if (image && INLINE_IMAGE_MIMES.has(image)) return renderImage(payload, image as ImageMediaType, ctx);

	const notes: string[] = [];
	const { url, bytes, mime } = payload;
	const rendered = (method: string, content: string): RenderedPayload => ({
		contentType: mime || "application/octet-stream",
		method,
		content,
		notes,
	});
	const document = documentExtension(payload);
	if (image) {
		notes.push(`Image MIME type ${image} cannot be shown to the model; returning text metadata only`);
	} else if (document) {
		const converted = await convertBufferWithMarkit(bytes, document, ptree.combineSignals(ctx.signal, ctx.timeoutMs));
		if (converted.ok && converted.content.trim().length > MIN_CONVERTED_CHARS) {
			notes.push("Converted with markit");
			return rendered("markit", converted.content);
		}
		notes.push(
			converted.ok
				? "markit conversion produced no usable output"
				: `markit conversion failed${converted.error ? `: ${converted.error}` : ""}`,
		);
	}

	const container = containerRenderer(payload);
	if (container) {
		try {
			return rendered(container.method, await container.render());
		} catch (error) {
			notes.push(`${container.label} rendering failed: ${errorMessage(error)}`);
		}
	}
	return rendered("binary", binaryNotice(url, mime, bytes.byteLength));
}

/** The extension markit knows the payload by, from its name, its MIME type or a PDF's first bytes; undefined for anything else. */
function documentExtension({ bytes, mime, extension }: UrlPayload): string | undefined {
	if (CONVERTIBLE_EXTENSIONS.has(extension)) return extension;
	const byMime = CONVERTIBLE_MIME_EXTENSIONS.get(mime);
	if (byMime) return byMime;
	return Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 5)).toString("latin1") === "%PDF-" ? ".pdf" : undefined;
}

function containerRenderer(
	payload: UrlPayload,
): { method: string; label: string; render: () => Promise<string> } | undefined {
	const { url, bytes, mime, extension } = payload;
	if (mime === "application/x-ipynb+json" || extension === ".ipynb") {
		return {
			method: "notebook",
			label: "Notebook",
			render: async () => notebookToEditableText(new TextDecoder().decode(bytes), url),
		};
	}
	if (SQLITE_MIMES.has(mime) || SQLITE_EXTENSIONS.has(extension) || looksLikeSqlite(bytes)) {
		return { method: "sqlite", label: "SQLite", render: () => renderSqlite(bytes) };
	}
	// OOXML and EPUB are zips too; a failed conversion must not turn into a listing of their XML parts.
	const format =
		ARCHIVE_FORMAT_HINTS.find(([, hints]) => hints.includes(extension) || hints.includes(mime))?.[0] ??
		(documentExtension(payload) ? undefined : sniffArchiveFormat(bytes));
	if (!format) return undefined;
	return { method: "archive", label: "Archive", render: () => listArchiveRoot(bytes, format, { limit: LIST_LIMIT }) };
}

async function renderSqlite(bytes: Uint8Array): Promise<string> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tool-plus-url-sqlite-"));
	try {
		const file = path.join(dir, "payload.sqlite");
		await fs.writeFile(file, bytes);
		return renderTableList(applyListLimit(await runSqlite(file, { kind: "list" }), { limit: LIST_LIMIT }).items);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
}

/**
 * DSH has no inline base64 image block: a picture reaches the model only as an
 * attachment committed through the bridge. Every other outcome is plain text
 * that says why there is no picture.
 */
async function renderImage(payload: UrlPayload, mime: ImageMediaType, ctx: PayloadContext): Promise<RenderedPayload> {
	const { url, bytes } = payload;
	const { settings } = ctx.session;
	const notes: string[] = [];
	const text = (method: string, content: string, contentType: string = mime): RenderedPayload => ({
		contentType,
		method,
		content,
		notes,
	});

	if (settings.get("images.blockImages") === true) {
		notes.push("Image reading is disabled (images.blockImages)");
		return text("image-metadata", `Fetched image content (${mime}). Image reading is disabled.`);
	}
	const tooLarge = (note: string): RenderedPayload => {
		notes.push(note);
		return text("image-too-large", `Fetched image content (${mime}), but it is too large to inline render.`);
	};
	if (bytes.byteLength > MAX_INLINE_IMAGE_SOURCE_BYTES) {
		return tooLarge(
			`Image exceeds inline source limit (${bytes.byteLength} bytes > ${MAX_INLINE_IMAGE_SOURCE_BYTES} bytes)`,
		);
	}

	let resized: ResizedImage | undefined;
	try {
		const maxSide = settings.get("images.resizeMaxSide");
		resized = await resizeImage(
			{ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: mime },
			{
				maxBytes: MAX_INLINE_IMAGE_OUTPUT_BYTES,
				excludeWebP: settings.get("images.excludeWebp") === true ? true : undefined,
				maxWidth: maxSide,
				maxHeight: maxSide,
				minDimension: settings.get("images.resizeMinSide"),
				jpegQuality: settings.get("images.resizeJpegQuality"),
			},
		);
	} catch (error) {
		// Only a WebP source that cannot be proven decodable under excludeWebP gets here.
		notes.push(`Image resize failed: ${errorMessage(error).split("\n")[0]}`);
	}
	if (!resized || Math.min(resized.originalWidth, resized.originalHeight, resized.width, resized.height) <= 0) {
		notes.push(`Fetched payload could not be decoded as ${mime}; returning text metadata only`);
		return text("image-invalid", `Fetched payload was labeled ${mime}, but bytes were not a valid image.`);
	}
	if (resized.buffer.length > MAX_INLINE_IMAGE_OUTPUT_BYTES) {
		return tooLarge(
			`Image exceeds inline output limit after resize (${resized.buffer.length} bytes > ${MAX_INLINE_IMAGE_OUTPUT_BYTES} bytes)`,
		);
	}

	const metadata = (content: string): RenderedPayload => {
		const dimensions = formatDimensionNote(resized);
		return text("image-metadata", dimensions ? `${content}\n${dimensions}` : content, resized.mimeType);
	};
	const bridge = ctx.session.imageBridge?.();
	if (!bridge?.attachments?.saveImage) return metadata(`Fetched image content (${resized.mimeType}).`);
	if ((await bridge.routeImageSupport()) === "unsupported") {
		notes.push("Image not attached: the current model does not accept image input");
		const { mimeType, width, height, buffer } = resized;
		return metadata(
			formatImageUnsupportedNote(
				url,
				{ mimeType, width, height, bytes: buffer.byteLength },
				"the current model does not accept image input",
			),
		);
	}
	try {
		const attachment = await saveImageViaBridge(bridge, {
			data: resized.buffer,
			mediaType: resized.mimeType as ImageMediaType,
			name: path.basename(new URL(url).pathname) || "image",
			displayPath: url,
		});
		if (attachment.bytes > imageByteCap(bridge, MAX_INLINE_IMAGE_SOURCE_BYTES)) {
			throw new Error("committed image exceeds the deployment's attachment byte cap");
		}
		return { ...text("image", formatImageEnvelope(url, attachment), resized.mimeType), attachment };
	} catch (error) {
		notes.push("Image commit to attachments failed; returning text metadata only");
		return metadata(
			`Fetched image content (${resized.mimeType}), but it could not be committed for display: ${errorMessage(error)}`,
		);
	}
}
