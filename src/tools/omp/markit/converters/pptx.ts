// Adapted from markit-ai (MIT). See ../NOTICE.
import * as path from "node:path";
import { unzip, unzipText } from "../../../shared/archive/index.ts";
import type { ConversionResult, Converter, StreamInfo } from "../types";
import { createPartParser, readRelationships } from "./ooxml";

const EXTENSIONS = [".pptx"];
const MIMETYPES = ["application/vnd.openxmlformats-officedocument.presentationml.presentation"];
const NAMESPACES = [
	["http://schemas.openxmlformats.org/presentationml/2006/main", "p"],
	["http://schemas.openxmlformats.org/drawingml/2006/main", "a"],
] as const;

/** A text value: bare string/number, or a `{ "#text" }` node when the element carries attributes. */
type XmlText = string | number | { "#text"?: string };

interface TextRun {
	"a:t"?: XmlText;
}
interface Paragraph {
	"a:r"?: TextRun | TextRun[];
}
interface TextBody {
	"a:p"?: Paragraph | Paragraph[];
}
interface CNvPr {
	"@_name": string;
}
interface Placeholder {
	"@_type": string;
}
interface NvPr {
	"p:ph"?: Placeholder;
}
interface NvSpPr {
	"p:cNvPr"?: CNvPr;
	"p:nvPr"?: NvPr;
}
interface NvPicPr {
	"p:cNvPr"?: CNvPr;
}
interface Shape {
	"p:txBody"?: TextBody;
	"p:nvSpPr"?: NvSpPr;
}
interface Blip {
	"@_r:embed": string;
}
interface BlipFill {
	"a:blip"?: Blip;
}
interface Picture {
	"p:blipFill"?: BlipFill;
	"p:nvSpPr"?: NvSpPr;
	"p:nvPicPr"?: NvPicPr;
}
interface TableCell {
	"a:txBody"?: TextBody;
}
interface TableRow {
	"a:tc"?: TableCell | TableCell[];
}
interface Table {
	"a:tr"?: TableRow | TableRow[];
}
interface GraphicData {
	"a:tbl"?: Table;
}
interface Graphic {
	"a:graphicData"?: GraphicData;
}
interface GraphicFrame {
	"a:graphic"?: Graphic;
}
interface SpTree {
	"p:sp"?: Shape | Shape[];
	"p:pic"?: Picture | Picture[];
	"p:graphicFrame"?: GraphicFrame | GraphicFrame[];
}
interface CSld {
	"p:spTree"?: SpTree;
}
interface SlideDoc {
	"p:sld"?: { "p:cSld"?: CSld };
}
interface NotesDoc {
	"p:notes"?: { "p:cSld"?: CSld };
}
interface SldId {
	"@_r:id": string;
}
interface PresentationDoc {
	"p:presentation"?: { "p:sldIdLst"?: { "p:sldId"?: SldId | SldId[] } };
}

export class PptxConverter implements Converter {
	name = "pptx";

	accepts(streamInfo: StreamInfo): boolean {
		if (streamInfo.extension && EXTENSIONS.includes(streamInfo.extension)) return true;
		if (streamInfo.mimetype && MIMETYPES.some(m => streamInfo.mimetype?.startsWith(m))) return true;
		return false;
	}

	async convert(input: Buffer, streamInfo: StreamInfo): Promise<ConversionResult> {
		const entries = await unzip(input);
		const parser = createPartParser(NAMESPACES);
		// Get slide order from presentation.xml
		const presXml = unzipText(entries, "ppt/presentation.xml");
		if (!presXml) throw new Error("Invalid PPTX: missing presentation.xml");
		const pres = parser.parse(presXml) as PresentationDoc;
		const sldIdList = pres["p:presentation"]?.["p:sldIdLst"]?.["p:sldId"];
		const sldIds = Array.isArray(sldIdList) ? sldIdList : sldIdList ? [sldIdList] : [];
		// Get relationship mappings
		const relationships = readRelationships(parser, entries, "ppt/_rels/presentation.xml.rels");
		// Map slide IDs to file paths in order
		const slidePaths: string[] = [];
		for (const sld of sldIds) {
			const rId = sld["@_r:id"];
			const target = relationships.get(rId)?.target;
			if (target) slidePaths.push(partTarget("ppt", target));
		}
		// If we couldn't resolve from rels, fall back to finding slide files
		if (slidePaths.length === 0) {
			const slideFiles = Object.keys(entries)
				.filter(f => /^ppt\/slides\/slide\d+\.xml$/.test(f))
				.sort((a, b) => {
					const na = parseInt(a.match(/slide(\d+)/)?.[1] || "0", 10);
					const nb = parseInt(b.match(/slide(\d+)/)?.[1] || "0", 10);
					return na - nb;
				});
			slidePaths.push(...slideFiles);
		}
		const imageDir = streamInfo.imageDir;
		const sections: string[] = [];
		let imageCount = 0;
		for (let i = 0; i < slidePaths.length; i++) {
			const slideXml = unzipText(entries, slidePaths[i]);
			if (!slideXml) continue;
			const slide = parser.parse(slideXml) as SlideDoc;
			const spTree = slide["p:sld"]?.["p:cSld"]?.["p:spTree"];
			if (!spTree) continue;
			// Slide-level rels name the slide's images and notes
			const directory = path.posix.dirname(slidePaths[i]);
			const slideRels = readRelationships(parser, entries, `${directory}/_rels/${path.posix.basename(slidePaths[i])}.rels`);
			const slideLines = [`<!-- Slide ${i + 1} -->`];
			const shapes = spTree["p:sp"];
			const shapeList = Array.isArray(shapes) ? shapes : shapes ? [shapes] : [];
			let isTitle = true;
			for (const shape of shapeList) {
				const text = this.extractText(shape);
				if (!text) continue;
				if (isTitle) {
					slideLines.push(`# ${text}`);
					isTitle = false;
				} else {
					slideLines.push(text);
				}
			}
			// Extract embedded images
			const pics = toList(spTree["p:pic"]);
			for (const pic of pics) {
				const blipFill = pic["p:blipFill"];
				const rEmbed = blipFill?.["a:blip"]?.["@_r:embed"];
				if (!rEmbed) continue;
				const target = slideRels.get(rEmbed)?.target;
				if (!target) continue;
				const imagePath = partTarget(directory, target);
				const buf = entries[imagePath];
				if (!buf) continue;
				imageCount++;
				const name =
					pic["p:nvSpPr"]?.["p:cNvPr"]?.["@_name"] ||
					pic["p:nvPicPr"]?.["p:cNvPr"]?.["@_name"] ||
					`image_${imageCount}`;
				if (imageDir) {
					try {
						const ext = imagePath.split(".").pop() || "png";
						const filename = `slide${i + 1}_${imageCount}.${ext}`;
						const filepath = path.join(imageDir, filename);
						await Bun.write(filepath, buf);
						slideLines.push(`![${name}](${filepath})`);
					} catch {
						slideLines.push(`<!-- image: ${name} (slide ${i + 1}) -->`);
					}
				} else {
					slideLines.push(`<!-- image: ${name} (slide ${i + 1}) -->`);
				}
			}
			// Tables
			const graphicFrames = spTree["p:graphicFrame"];
			const gfList = Array.isArray(graphicFrames) ? graphicFrames : graphicFrames ? [graphicFrames] : [];
			for (const gf of gfList) {
				const table = this.extractTable(gf);
				if (table) slideLines.push(table);
			}
			// Notes parts are numbered on their own: slide 5's notes can be notesSlide1.xml
			const notesTarget = [...slideRels.values()].find(({ kind }) => kind === "notesSlide")?.target;
			const noteXml = notesTarget && unzipText(entries, partTarget(directory, notesTarget));
			if (noteXml) {
				const note = parser.parse(noteXml) as NotesDoc;
				const noteSpTree = note["p:notes"]?.["p:cSld"]?.["p:spTree"];
				if (noteSpTree) {
					const noteShapes = noteSpTree["p:sp"];
					const noteList = Array.isArray(noteShapes) ? noteShapes : noteShapes ? [noteShapes] : [];
					const noteTexts: string[] = [];
					for (const ns of noteList) {
						// Skip slide image placeholder
						const phType = ns["p:nvSpPr"]?.["p:nvPr"]?.["p:ph"]?.["@_type"];
						if (phType === "sldImg") continue;
						const t = this.extractText(ns);
						if (t) noteTexts.push(t);
					}
					if (noteTexts.length > 0) {
						slideLines.push("\n### Notes:");
						slideLines.push(noteTexts.join("\n"));
					}
				}
			}
			sections.push(slideLines.join("\n"));
		}
		return { markdown: sections.join("\n\n").trim() };
	}

	extractText(shape: Shape): string {
		const txBody = shape["p:txBody"];
		if (!txBody) return "";
		const paragraphs = txBody["a:p"];
		const pList = Array.isArray(paragraphs) ? paragraphs : paragraphs ? [paragraphs] : [];
		const lines: string[] = [];
		for (const p of pList) {
			const runs = p["a:r"];
			const rList = Array.isArray(runs) ? runs : runs ? [runs] : [];
			const parts: string[] = [];
			for (const r of rList) {
				const t = r["a:t"];
				if (t != null) parts.push(typeof t === "object" ? t["#text"] || "" : String(t));
			}
			if (parts.length > 0) lines.push(parts.join(""));
		}
		return lines.join("\n").trim();
	}

	extractTable(gf: GraphicFrame): string | null {
		const tbl = gf?.["a:graphic"]?.["a:graphicData"]?.["a:tbl"];
		if (!tbl) return null;
		const rows = tbl["a:tr"];
		const rowList = Array.isArray(rows) ? rows : rows ? [rows] : [];
		if (rowList.length === 0) return null;
		const mdRows: string[][] = [];
		for (const row of rowList) {
			const cells = row["a:tc"];
			const cellList = Array.isArray(cells) ? cells : cells ? [cells] : [];
			const cellTexts: string[] = [];
			for (const cell of cellList) {
				const txBody = cell["a:txBody"];
				if (!txBody) {
					cellTexts.push("");
					continue;
				}
				const paragraphs = txBody["a:p"];
				const pList = Array.isArray(paragraphs) ? paragraphs : paragraphs ? [paragraphs] : [];
				const parts: string[] = [];
				for (const p of pList) {
					const runs = p["a:r"];
					const rList = Array.isArray(runs) ? runs : runs ? [runs] : [];
					for (const r of rList) {
						const t = r["a:t"];
						if (t != null) parts.push(typeof t === "object" ? t["#text"] || "" : String(t));
					}
				}
				cellTexts.push(parts.join(" "));
			}
			mdRows.push(cellTexts);
		}
		if (mdRows.length === 0) return null;
		const [header, ...body] = mdRows;
		const lines: string[] = [];
		lines.push(`| ${header.join(" | ")} |`);
		lines.push(`| ${header.map(() => "---").join(" | ")} |`);
		for (const row of body) {
			while (row.length < header.length) row.push("");
			lines.push(`| ${row.join(" | ")} |`);
		}
		return lines.join("\n");
	}
}

/** The package path a relationship of a part in `directory` points to. */
function partTarget(directory: string, target: string): string {
	return path.posix.resolve("/", directory, target).slice(1);
}

function toList<T>(val: T | T[] | undefined): T[] {
	if (!val) return [];
	return Array.isArray(val) ? val : [val];
}
