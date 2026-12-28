//! The tree as an array of objects.

use super::{Layout, Place, Report, Writer};
use crate::cmds::tree::{
	charset::Indent,
	columns::{Columns, Field},
	entry::{Entry, Kind},
};

pub struct Json {
	columns: Columns,
	full_paths: bool,
	layout: Layout,
	/// Whether something has been written that the report comes after.
	any: bool,
}

impl Json {
	pub fn new(columns: Columns, full_paths: bool, indent: Option<Indent>) -> Self {
		Self { columns, full_paths, layout: Layout::new(indent), any: false }
	}
}

impl Writer for Json {
	fn begin(&mut self, out: &mut Vec<u8>) {
		out.push(b'[');
		self.layout.end(out);
	}

	fn enter(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		self.any = true;
		if !place.first {
			out.push(b',');
			self.layout.end(out);
		}
		self.layout.start(entry_level(place), out);
		out.extend(format!("{{\"type\":\"{}\",\"name\":", kind(entry)).bytes());
		string(if self.full_paths { entry.path_without_slash() } else { entry.name() }, out);
		if let Some(link) = &entry.link {
			out.extend(b",\"target\":");
			string(link.target.as_encoded_bytes(), out);
		}
		for Field { key, value, number, .. } in self.columns.fields(entry) {
			out.extend(format!(",\"{key}\":").bytes());
			if number {
				out.extend(value.bytes());
			} else {
				string(value.as_bytes(), out);
			}
		}
		if let Some(note) = &entry.note {
			out.extend(b",\"info\":");
			string(note.join("\n").as_bytes(), out);
		}
		if let Some(trouble) = entry.trouble() {
			out.extend(format!(",\"contents\":[{{\"error\":\"{trouble}\"}}]").bytes());
		}
		if entry.children().is_empty() {
			out.push(b'}');
		} else {
			out.extend(b",\"contents\":[");
			self.layout.end(out);
		}
	}

	fn leave(&mut self, _entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		self.layout.end(out);
		self.layout.start(entry_level(place), out);
		out.extend(b"]}");
	}

	fn end(&mut self, report: Option<&Report>, out: &mut Vec<u8>) {
		if let Some(report) = report {
			if self.any {
				out.push(b',');
				self.layout.end(out);
			}
			self.layout.start(1, out);
			out.extend(b"{\"type\":\"report\"");
			if report.bytes {
				out.extend(format!(",\"size\":{}", report.totals.bytes).bytes());
			}
			out.extend(format!(",\"directories\":{}", report.totals.directories).bytes());
			if report.files {
				out.extend(format!(",\"files\":{}", report.totals.files).bytes());
			}
			out.push(b'}');
		}
		self.layout.end(out);
		out.extend(b"]\n");
	}
}

fn entry_level(place: &Place) -> usize {
	place.more.len() + 1
}

/// What programs know a kind of file by. XML uses the same words.
pub fn kind(entry: &Entry) -> &'static str {
	match entry.nature.kind {
		Kind::Directory => "directory",
		Kind::File => "file",
		Kind::Link => "link",
		Kind::Fifo => "fifo",
		Kind::Socket => "socket",
		Kind::Block => "block",
		Kind::Character => "char",
		Kind::Missing => "unknown",
	}
}

fn string(text: &[u8], out: &mut Vec<u8>) {
	out.push(b'"');
	for letter in String::from_utf8_lossy(text).chars() {
		match letter {
			'"' => out.extend(b"\\\""),
			'\\' => out.extend(b"\\\\"),
			'\n' => out.extend(b"\\n"),
			'\r' => out.extend(b"\\r"),
			'\t' => out.extend(b"\\t"),
			'\u{8}' => out.extend(b"\\b"),
			'\u{c}' => out.extend(b"\\f"),
			'\0'..'\u{20}' => out.extend(format!("\\u{:04x}", u32::from(letter)).bytes()),
			_ => out.extend(letter.encode_utf8(&mut [0; 4]).bytes()),
		}
	}
	out.push(b'"');
}
