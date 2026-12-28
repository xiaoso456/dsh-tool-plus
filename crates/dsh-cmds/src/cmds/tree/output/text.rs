//! The usual tree for a terminal.

use super::{Place, Report, Writer, count, draw};
use crate::cmds::tree::{
	charset::Lines,
	columns::Columns,
	entry::{Entry, Kind, Link, Nature},
	hyperlink::Hyperlinks,
	names::Names,
	palette::Palette,
};

pub struct Text {
	pub columns: Columns,
	pub columns_first: bool,
	pub names: Names,
	/// Nothing with `-i`.
	pub lines: Option<Lines>,
	/// The lines beside comments, that `-i` leaves.
	pub note_lines: Lines,
	pub full_paths: bool,
	pub classify: bool,
	pub palette: Option<Palette>,
	pub hyperlinks: Option<Hyperlinks>,
}

impl Writer for Text {
	fn enter(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		let mut width = 0;
		let columns = (self.columns.any() && entry.nature.kind != Kind::Missing).then(|| self.columns.line(entry));
		if let (true, Some(columns)) = (self.columns_first, &columns) {
			out.extend(format!("{columns}  ").bytes());
			width = columns.chars().count() + 2;
		}
		draw(self.lines.as_ref(), place.more, out);
		if let (false, Some(columns)) = (self.columns_first, &columns) {
			out.extend(format!("{columns}  ").bytes());
		}
		self.name(entry, place, out);
		if let Some(trouble) = entry.trouble() {
			out.extend(format!("  [{trouble}]").bytes());
		}
		out.push(b'\n');
		if let Some(note) = &entry.note {
			self.note(note, width, place.more, out);
		}
	}

	fn end(&mut self, report: Option<&Report>, out: &mut Vec<u8>) {
		let Some(report) = report else { return };
		let bytes = if report.bytes { self.columns.total(report.totals.bytes) + " in " } else { String::new() };
		out.extend(format!("\n{bytes}{}\n", count(report)).bytes());
	}
}

impl Text {
	fn name(&self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		let name = if self.full_paths { entry.path_without_slash() } else { entry.name() };
		// All of a path can be slashes.
		let name = if name.is_empty() { entry.path.as_encoded_bytes() } else { name };
		let code = self.palette.as_ref().and_then(|palette| match &entry.link {
			Some(link) => palette.of_link(entry.name(), link.leads_to),
			None => palette.of(entry.name(), entry.nature),
		});
		self.label(name, code, entry, place, out);
		match &entry.link {
			Some(link) if entry.depth > 0 => self.target(link, entry, place, out),
			_ if self.classify => out.extend(mark(entry.nature)),
			_ => {},
		}
	}

	fn target(&self, link: &Link, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		let target = link.target.as_encoded_bytes();
		out.extend(b" -> ");
		let code = self.palette.as_ref().and_then(|palette| match link.leads_to {
			Some(nature) => palette.of(target, nature),
			None => palette.of_nothing(),
		});
		self.label(target, code, entry, place, out);
		if self.classify {
			out.extend(link.leads_to.and_then(mark));
		}
	}

	/// A name in its colour, that leads to the entry.
	fn label(&self, name: &[u8], code: Option<&str>, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		let paint = |out: &mut Vec<u8>| match &self.palette {
			Some(palette) => palette.paint(code, out, |out| self.names.write(name, out)),
			None => self.names.write(name, out),
		};
		match (&self.hyperlinks, &place.absolute) {
			(Some(links), Some(path)) if entry.nature.kind != Kind::Missing => links.wrap(path, entry.depth == 0, out, paint),
			_ => paint(out),
		}
	}

	fn note(&self, note: &[String], width: usize, more: &[bool], out: &mut Vec<u8>) {
		let lines = &self.note_lines;
		let (more, above) = more.split_last().unwrap_or((&false, &[]));
		for (index, line) in note.iter().enumerate() {
			out.extend(std::iter::repeat_n(b' ', width));
			for more in above {
				out.extend_from_slice(if *more { &lines.down } else { &lines.blank });
			}
			out.extend_from_slice(if *more { &lines.down_to_note } else { &lines.blank_to_note });
			out.extend(format!("{} {line}\n", lines.brace(index, note.len())).bytes());
		}
	}
}

/// The sign after a name that `ls -F` uses, too.
fn mark(nature: Nature) -> Option<u8> {
	match nature.kind {
		Kind::Directory => Some(b'/'),
		Kind::Link => Some(b'@'),
		Kind::Socket => Some(b'='),
		Kind::Fifo => Some(b'|'),
		Kind::File if nature.mode & 0o111 != 0 => Some(b'*'),
		_ => None,
	}
}
