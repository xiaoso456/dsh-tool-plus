//! Writers for the formats a tree can have.

mod html;
mod json;
mod text;
mod xml;

use std::path::PathBuf;

pub use self::{html::Html, json::Json, text::Text, xml::Xml};
use super::{
	charset::{Indent, Lines},
	entry::Entry,
};

/// Where an entry is in the tree.
pub struct Place<'a> {
	/// For each level below the operand down to the entry: whether more follows.
	pub more: &'a [bool],
	/// The first of those in its directory, or of the operands.
	pub first: bool,
	/// If anything needs it.
	pub absolute: Option<PathBuf>,
	/// Directories are not entered here because of `-L`.
	pub at_end: bool,
}

#[derive(Default)]
pub struct Totals {
	pub directories: u64,
	pub files: u64,
	pub bytes: u64,
}

/// What the report tells.
pub struct Report {
	pub totals: Totals,
	/// With `-d` there is nothing to say about files.
	pub files: bool,
	/// With `--du`
	pub bytes: bool,
}

/// Puts the parts of a tree into a buffer as they come.
pub trait Writer {
	fn begin(&mut self, _out: &mut Vec<u8>) {}
	/// An entry, before those in it. Its contents are known.
	fn enter(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>);
	/// After those in it.
	fn leave(&mut self, _entry: &Entry, _place: &Place, _out: &mut Vec<u8>) {}
	fn end(&mut self, report: Option<&Report>, out: &mut Vec<u8>);
}

/// The lines beside an entry.
fn draw(lines: Option<&Lines>, more: &[bool], out: &mut Vec<u8>) {
	let (Some(lines), Some((more, above))) = (lines, more.split_last()) else { return };
	for more in above {
		out.extend_from_slice(if *more { &lines.down } else { &lines.blank });
	}
	out.extend_from_slice(if *more { &lines.branch } else { &lines.corner });
}

/// `2 directories, 1 file`
fn count(report: &Report) -> String {
	let Totals { directories, files, .. } = report.totals;
	let mut text = format!("{directories} director{}", if directories == 1 { "y" } else { "ies" });
	if report.files {
		text += &format!(", {files} file{}", if files == 1 { "" } else { "s" });
	}
	text
}

/// How documents for programs are laid out: a level per line, or all on one line.
#[derive(Clone, Copy)]
struct Layout {
	width: Option<usize>,
}

impl Layout {
	fn new(indent: Option<Indent>) -> Self {
		Self { width: indent.map(Indent::width) }
	}

	fn start(self, level: usize, out: &mut Vec<u8>) {
		out.extend(std::iter::repeat_n(b' ', level * self.width.unwrap_or_default()));
	}

	fn end(self, out: &mut Vec<u8>) {
		if self.width.is_some() {
			out.push(b'\n');
		}
	}
}
