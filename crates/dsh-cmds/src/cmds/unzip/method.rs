//! What the compression methods are called in the different places.

use super::{
	archive::Entry,
	unpack::{BZIPPED, DEFLATED, DEFLATED_64, IMPLODED, SHRUNK, STORED},
};

struct Names {
	id: u16,
	/// In the list of `-v`.
	list: &'static str,
	/// In the short formats of zipinfo.
	short: &'static str,
	/// In the verbose one.
	long: &'static str,
	/// In a message.
	plain: &'static str,
}

const METHODS: [Names; 17] = [
	Names { id: STORED, list: "Stored", short: "stor", long: "none (stored)", plain: "store" },
	Names { id: SHRUNK, list: "Shrunk", short: "shrk", long: "shrunk", plain: "shrink" },
	Names { id: 2, list: "Reduce1", short: "re:1", long: "reduced (factor 1)", plain: "reduce" },
	Names { id: 3, list: "Reduce2", short: "re:2", long: "reduced (factor 2)", plain: "reduce" },
	Names { id: 4, list: "Reduce3", short: "re:3", long: "reduced (factor 3)", plain: "reduce" },
	Names { id: 5, list: "Reduce4", short: "re:4", long: "reduced (factor 4)", plain: "reduce" },
	Names { id: IMPLODED, list: "Implode", short: "i#:#", long: "imploded", plain: "implode" },
	Names { id: 7, list: "Token", short: "tokn", long: "tokenized", plain: "tokenize" },
	Names { id: DEFLATED, list: "Defl:#", short: "def#", long: "deflated", plain: "deflate" },
	Names { id: DEFLATED_64, list: "Def64#", short: "d64#", long: "deflated (enhanced-64k)", plain: "deflate64" },
	Names { id: 10, list: "ImplDCL", short: "dcli", long: "imploded (PK DCL)", plain: "DCL implode" },
	Names { id: BZIPPED, list: "BZip2", short: "bzp2", long: "bzipped", plain: "bzip2" },
	Names { id: 14, list: "LZMA", short: "lzma", long: "LZMA-ed", plain: "LZMA" },
	Names { id: 18, list: "Terse", short: "ters", long: "tersed (IBM)", plain: "IBM/Terse" },
	Names { id: 19, list: "IBMLZ77", short: "lz77", long: "LZ77-compressed (IBM)", plain: "IBM LZ77" },
	Names { id: 97, list: "WavPack", short: "wavp", long: "WavPacked", plain: "WavPack" },
	Names { id: 98, list: "PPMd", short: "ppmd", long: "PPMd-ed", plain: "PPMd" },
];

fn find(id: u16) -> Option<&'static Names> {
	METHODS.iter().find(|names| names.id == id)
}

/// How hard deflate tried.
fn effort(entry: &Entry) -> usize {
	usize::from(entry.flags >> 1 & 3)
}

fn effort_letter(entry: &Entry) -> &'static str {
	["N", "X", "F", "S"][effort(entry)]
}

pub fn in_list(entry: &Entry) -> String {
	match (find(entry.method), entry.method) {
		(Some(names), _) => names.list.replace('#', effort_letter(entry)),
		(None, id @ ..=999) => format!("Unk:{id:03}"),
		(None, id) => format!("Unk{id:04X}"),
	}
}

pub fn in_short(entry: &Entry) -> String {
	match (find(entry.method), entry.method) {
		(_, IMPLODED) => format!("i{}:{}", dictionary(entry), trees(entry)),
		(Some(names), _) => names.short.replace('#', effort_letter(entry)),
		(None, id @ ..=999) => format!("u{id:03}"),
		(None, id) => format!("{id:04X}"),
	}
}

pub fn in_long(entry: &Entry) -> String {
	find(entry.method).map_or_else(|| format!("unknown ({})", entry.method), |names| names.long.to_owned())
}

/// What a method that cannot be unpacked is called, if it is known at all.
pub fn plain(id: u16) -> Option<&'static str> {
	find(id).map(|names| names.plain)
}

/// How hard deflate tried, in a word.
pub fn effort_word(entry: &Entry) -> Option<&'static str> {
	let words = ["normal", "maximum", "fast", "superfast"];
	matches!(entry.method, DEFLATED | DEFLATED_64).then(|| words[effort(entry)])
}

/// The kilobytes that implode looks back.
pub fn dictionary(entry: &Entry) -> u8 {
	if entry.flags & 2 != 0 { 8 } else { 4 }
}

/// How many trees implode uses.
pub fn trees(entry: &Entry) -> u8 {
	if entry.flags & 4 != 0 { 3 } else { 2 }
}
