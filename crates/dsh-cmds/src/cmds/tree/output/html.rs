//! The tree as a page with links.

use std::{fs, mem, path::Path};

use super::{Place, Report, Writer, count, draw};
use crate::cmds::tree::{
	charset::Lines,
	columns::Columns,
	entry::{Entry, Kind},
	help,
	hyperlink::encoded,
	options::{PAGE, Page},
};

const STYLE: &str = "\
  body, p { font-family: monospace, sans-serif; color: black; }
  p { margin: 0; padding: 0; }
  a { text-decoration: none; }
  a:hover { text-decoration: underline; background-color: yellow; }
  .VERSION { font-family: sans-serif; font-size: small; }
  .NORM { color: black; }
  .DIR { color: blue; }
  .LINK { color: aqua; }
  .EXEC { color: green; }
  .FIFO { color: purple; }
  .SOCK { color: fuchsia; }
  .CHAR, .BLOCK { color: olive; }
";

pub struct Html {
	pub page: Page,
	pub columns: Columns,
	pub charset: String,
	/// Nothing with `-i`.
	pub lines: Option<Lines>,
	pub full_paths: bool,
	/// Whether names have the classes of kinds of files.
	pub colors: bool,
	/// Whether directories where the levels end have a page of their own.
	pub rerun: bool,
}

impl Writer for Html {
	fn begin(&mut self, out: &mut Vec<u8>) {
		if let Some(file) = &self.page.intro {
			return copy(file, out);
		}
		let title = escaped(self.page.title.as_deref().unwrap_or("Directory Tree").as_bytes());
		let (charset, generator) = (escaped(self.charset.as_bytes()), help::name());
		out.extend(
			format!(
				"<!DOCTYPE html>\n<html>\n<head>\n \
				 <meta http-equiv=\"Content-Type\" content=\"text/html; charset={charset}\">\n \
				 <meta name=\"GENERATOR\" content=\"{generator}\">\n \
				 <title>{title}</title>\n <style>\n{STYLE} </style>\n</head>\n\
				 <body>\n\t<h1>{title}</h1><p>\n"
			)
			.bytes(),
		);
	}

	fn enter(&mut self, entry: &Entry, place: &Place, out: &mut Vec<u8>) {
		if self.lines.is_some() {
			out.push(b'\t');
		}
		let mut lines = Vec::new();
		draw(self.lines.as_ref(), place.more, &mut lines);
		// Spaces next to each other would become one.
		for byte in lines {
			match byte {
				b' ' => out.extend(b"&nbsp;"),
				_ => out.push(byte),
			}
		}
		let exists = entry.nature.kind != Kind::Missing;
		if self.columns.any() && exists {
			out.extend(self.columns.line(entry).replace(' ', "&nbsp;").bytes());
			out.extend("&nbsp;".repeat(4).bytes());
		}
		out.extend(b"<a");
		if self.colors && exists {
			out.extend(format!(" class=\"{}\"", class(entry)).bytes());
		}
		if let Some(note) = &entry.note {
			out.extend(format!(" title=\"{}\"", escaped(note.join("\n").as_bytes())).bytes());
		}
		if self.page.links && exists {
			out.extend(format!(" href=\"{}\"", self.address(entry, place)).bytes());
		}
		let name = if self.full_paths { entry.path_without_slash() } else { entry.name() };
		out.extend(format!(">{}</a>", escaped(name)).bytes());
		if let Some(trouble) = entry.trouble() {
			out.extend(format!("  [{trouble}]").bytes());
		}
		out.extend(b"<br>\n");
	}

	fn end(&mut self, report: Option<&Report>, out: &mut Vec<u8>) {
		if let Some(report) = report {
			let bytes = if report.bytes { self.columns.total(report.totals.bytes) + " in " } else { String::new() };
			out.extend(format!("<br><br><p>\n\n{bytes}{}\n\n</p>\n", count(report)).bytes());
		}
		match mem::take(&mut self.page.outro) {
			Some(file) => copy(&file, out),
			None => {
				out.extend(format!("\t<hr>\n\t<p class=\"VERSION\">{}</p>\n</body>\n</html>\n", help::name()).bytes());
			},
		}
	}
}

impl Html {
	fn address(&self, entry: &Entry, place: &Place) -> String {
		let path = entry.path_without_slash();
		let path = if self.page.base_is_operand {
			// Without the operand, and that is without its name at the start.
			let operand = if entry.depth == 0 { path.len() } else { length_of_operand(entry) };
			&path[operand..]
		} else {
			path
		};
		let slash = if entry.leads_to_directory() { "/" } else { "" };
		let page = if self.rerun && place.at_end && entry.depth > 0 { PAGE } else { "" };
		format!("{}{}{slash}{page}", escaped(self.page.base.as_bytes()), encoded(path))
	}
}

/// How much of the path is the operand: all but the names of the levels below it.
fn length_of_operand(entry: &Entry) -> usize {
	let path = entry.path.as_encoded_bytes();
	let mut slashes = path.iter().enumerate().rev().filter(|(_, byte)| **byte == b'/');
	slashes.nth(entry.depth - 1).map_or(0, |(at, _)| at)
}

fn copy(file: &Path, out: &mut Vec<u8>) {
	match fs::read(file) {
		Ok(text) => out.extend(text),
		Err(error) => eprintln!("tree: {}: {}", file.display(), crate::host::strerror(&error)),
	}
}

fn class(entry: &Entry) -> &'static str {
	let nature = entry.link.as_ref().and_then(|link| link.leads_to).unwrap_or(entry.nature);
	match nature.kind {
		Kind::Directory => "DIR",
		Kind::Link => "LINK",
		Kind::Fifo => "FIFO",
		Kind::Socket => "SOCK",
		Kind::Block => "BLOCK",
		Kind::Character => "CHAR",
		Kind::File if nature.mode & 0o111 != 0 => "EXEC",
		Kind::File | Kind::Missing => "NORM",
	}
}

fn escaped(text: &[u8]) -> String {
	String::from_utf8_lossy(text).replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}
