//! The tree as an XML document.

use super::{Layout, Place, Report, Writer, json::kind};
use crate::cmds::tree::{
	charset::Indent,
	columns::{Columns, Field},
	entry::Entry,
};

pub struct Xml {
	columns: Columns,
	full_paths: bool,
	charset: String,
	layout: Layout,
}

impl Xml {
	pub fn new(columns: Columns, full_paths: bool, charset: String, indent: Option<Indent>) -> Self {
		Self { columns, full_paths, charset, layout: Layout::new(indent) }
	}

	fn line(&self, level: usize, text: &str, out: &mut Vec<u8>) {
		self.layout.start(level, out);
		out.extend(text.bytes());
		self.layout.end(out);
	}
}

impl Writer for Xml {
	fn begin(&mut self, out: &mut Vec<u8>) {
		self.line(0, &format!("<?xml version=\"1.0\" encoding=\"{}\"?>", escaped(self.charset.as_bytes())), out);
		self.line(0, "<tree>", out);
	}

	fn enter(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		self.layout.start(place.more.len() + 1, out);
		out.extend(format!("<{}", kind(entry)).bytes());
		let mut attribute = |key: &str, value: &[u8]| out.extend(format!(" {key}=\"{}\"", escaped(value)).bytes());
		attribute("name", if self.full_paths { entry.path_without_slash() } else { entry.name() });
		if let Some(link) = &entry.link {
			attribute("target", link.target.as_encoded_bytes());
		}
		for Field { key, value, .. } in self.columns.fields(entry) {
			attribute(key, value.as_bytes());
		}
		if let Some(note) = &entry.note {
			attribute("info", note.join("\n").as_bytes());
		}
		out.push(b'>');
		if let Some(trouble) = entry.trouble() {
			out.extend(format!("<error>{trouble}</error>").bytes());
		}
		if entry.children().is_empty() {
			out.extend(format!("</{}>", kind(entry)).bytes());
		}
		self.layout.end(out);
	}

	fn leave(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		self.line(place.more.len() + 1, &format!("</{}>", kind(entry)), out);
	}

	fn end(&mut self, report: Option<&Report>, out: &mut Vec<u8>) {
		if let Some(report) = report {
			self.line(1, "<report>", out);
			if report.bytes {
				self.line(2, &format!("<size>{}</size>", report.totals.bytes), out);
			}
			self.line(2, &format!("<directories>{}</directories>", report.totals.directories), out);
			if report.files {
				self.line(2, &format!("<files>{}</files>", report.totals.files), out);
			}
			self.line(1, "</report>", out);
		}
		self.line(0, "</tree>", out);
	}
}

/// As an attribute. What a document must not have in it, not even as a number,
/// is replaced.
fn escaped(text: &[u8]) -> String {
	let mut escaped = String::with_capacity(text.len());
	for letter in String::from_utf8_lossy(text).chars() {
		match letter {
			'&' => escaped.push_str("&amp;"),
			'<' => escaped.push_str("&lt;"),
			'>' => escaped.push_str("&gt;"),
			'"' => escaped.push_str("&quot;"),
			'\t' | '\n' | '\r' => escaped.push_str(&format!("&#{};", u32::from(letter))),
			'\0'..'\u{20}' | '\u{fffe}' | '\u{ffff}' => escaped.push(char::REPLACEMENT_CHARACTER),
			_ => escaped.push(letter),
		}
	}
	escaped
}
