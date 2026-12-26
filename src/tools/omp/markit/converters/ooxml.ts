/** What the Office Open XML converters share: how a part is parsed, and the parts it points to. */
import { XMLParser } from "../../utils/xml";
import { type Unzipped, unzipText } from "../../../shared/archive/index.ts";

/** Office relationships namespace, written `r:` on relationship-ID attributes (`r:id`, `r:embed`). */
const OFFICE_RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELATIONSHIPS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";

export interface Relationship {
	/** Last segment of the relationship type URI (`slide`, `image`, `notesSlide`). */
	kind: string;
	/** Stored target; callers interpret it relative to the owning part. */
	target: string;
}

interface RelationshipNode {
	"@_Id"?: string;
	"@_Type"?: string;
	"@_Target"?: string;
}
interface RelationshipsDoc {
	Relationships?: { Relationship?: RelationshipNode | RelationshipNode[] };
}

/** A parser for one format's parts, whose `namespaces` maps the format's own URIs to the prefixes it is read by. */
export function createPartParser(namespaces: Iterable<readonly [string, string]>): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: "@_",
		textNodeName: "#text",
		processEntities: { maxTotalExpansions: 1_000_000 },
		namespaces: new Map([[OFFICE_RELATIONSHIPS_NS, "r"], [PACKAGE_RELATIONSHIPS_NS, ""], ...namespaces]),
	});
}

/** A part's relationships by ID; empty when the part has none. */
export function readRelationships(parser: XMLParser, entries: Unzipped, relsPath: string): Map<string, Relationship> {
	const byId = new Map<string, Relationship>();
	const xml = unzipText(entries, relsPath);
	if (!xml) return byId;
	const items = (parser.parse(xml) as RelationshipsDoc).Relationships?.Relationship ?? [];
	for (const { "@_Id": id, "@_Type": type = "", "@_Target": target } of Array.isArray(items) ? items : [items]) {
		if (id && target) byId.set(id, { kind: type.slice(type.lastIndexOf("/") + 1), target });
	}
	return byId;
}
