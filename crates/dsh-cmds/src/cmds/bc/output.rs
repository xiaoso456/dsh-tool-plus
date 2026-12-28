//! Standard output, with the lines cut the way `bc` cuts them.

use std::io::{self, BufWriter, Write};

use crate::host::OutputStream;

pub struct Output {
	writer: BufWriter<OutputStream>,
	/// How many characters go on a line before it is continued on the next.
	width: Option<usize>,
	/// Whether text is cut as well as numbers.
	cuts_text: bool,
	column: usize,
}

/// What `BC_LINE_LENGTH` is when it is not set, and the least it can be.
const DEFAULT_LENGTH: usize = 70;
const MIN_LENGTH: usize = 3;

impl Output {
	/// `length` includes the backslash and the end of the line; 0 leaves lines whole.
	pub fn new(stream: OutputStream, length: Option<&str>, cuts_text: bool) -> Self {
		let width = match length.map_or(DEFAULT_LENGTH, |length| length.trim().parse().unwrap_or(DEFAULT_LENGTH)) {
			0 => None,
			length if length < MIN_LENGTH => Some(DEFAULT_LENGTH - 2),
			length => Some(length - 2),
		};
		Self { writer: BufWriter::with_capacity(1 << 16, stream), width, cuts_text, column: 0 }
	}

	pub fn number(&mut self, digits: &str) -> io::Result<()> {
		self.write_cut(digits.as_bytes())
	}

	pub fn end_line(&mut self) -> io::Result<()> {
		self.column = 0;
		self.writer.write_all(b"\n")
	}

	pub fn text(&mut self, text: &[u8]) -> io::Result<()> {
		for (at, line) in text.split(|byte| *byte == b'\n').enumerate() {
			if at > 0 {
				self.end_line()?;
			}
			if self.cuts_text {
				self.write_cut(line)?;
			} else {
				self.writer.write_all(line)?;
			}
		}
		Ok(())
	}

	fn write_cut(&mut self, mut line: &[u8]) -> io::Result<()> {
		if let Some(width) = self.width {
			while self.column + line.len() > width {
				let (part, rest) = line.split_at(width - self.column);
				self.writer.write_all(part)?;
				self.writer.write_all(b"\\\n")?;
				self.column = 0;
				line = rest;
			}
			self.column += line.len();
		}
		self.writer.write_all(line)
	}

	pub fn flush(&mut self) -> io::Result<()> {
		self.writer.flush()
	}
}
