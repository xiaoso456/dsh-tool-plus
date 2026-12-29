//! What unzip says, where it says it, and the codes it ends with.

use std::io::{self, BufRead, BufWriter, IsTerminal, Write};

use crate::host::OutputStream;

/// The codes unzip ends with. The worst of all archives counts, which is the highest.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(i32)]
pub enum Code {
	Fine = 0,
	Warning = 1,
	/// Something is wrong, but the rest was done.
	Error = 2,
	/// The archive is damaged.
	Damaged = 3,
	/// No password could be asked for.
	NoPassword = 5,
	NoArchive = 9,
	Usage = 10,
	/// No entry matches.
	Nothing = 11,
	Bomb = 12,
	DiskFull = 50,
	EndOfFile = 51,
	Unsupported = 81,
	WrongPassword = 82,
}

pub struct Console {
	out: BufWriter<OutputStream>,
	/// Somebody watches standard output.
	watched: bool,
	/// Trouble goes to standard output as well, as in a report of a test.
	together: bool,
	/// Of the terminal, which both streams are taken for.
	at_line_start: bool,
	failure: Option<io::Error>,
}

impl Console {
	pub fn new() -> Self {
		let out = OutputStream::Stdout;
		let watched = out.is_terminal();
		Self { out: BufWriter::with_capacity(1 << 16, out), watched, together: false, at_line_start: true, failure: None }
	}

	pub fn keep_together(&mut self) {
		self.together = true;
	}

	/// Goes to standard output.
	pub fn say(&mut self, text: impl AsRef<[u8]>) {
		let text = text.as_ref();
		let Some(last) = text.last() else { return };
		self.at_line_start = *last == b'\n';
		let mut written = self.out.write_all(text);
		if self.watched {
			written = written.and_then(|()| self.out.flush());
		}
		self.note(written);
	}

	/// Goes to standard error, unless everything is kept together.
	pub fn tell(&mut self, text: impl AsRef<str>) {
		let text = text.as_ref();
		if self.together {
			self.say(text);
			if self.watched || !OutputStream::Stderr.is_terminal() {
				return;
			}
		} else {
			// What was said before has to come first.
			let flushed = self.out.flush();
			self.note(flushed);
		}
		// There is nobody left to tell if this fails.
		let _ = OutputStream::Stderr.write_all(text.as_bytes());
		self.at_line_start = text.ends_with('\n');
	}

	/// Like `tell`, on a line of its own.
	pub fn tell_apart(&mut self, text: impl AsRef<str>) {
		let newline = if self.at_line_start { "" } else { "\n" };
		self.tell(format!("{newline}{}", text.as_ref()));
	}

	/// Ends the line on standard output if there is one.
	pub fn end_line(&mut self) {
		if !self.at_line_start {
			self.say("\n");
		}
	}

	/// Asks on standard error and reads a line, with its end. Nothing if there is no more.
	pub fn ask(&mut self, question: &str) -> Option<String> {
		self.tell(question);
		let mut answer = Vec::new();
		let read = io::stdin().lock().read_until(b'\n', &mut answer);
		self.at_line_start |= io::stdin().is_terminal();
		read.ok().filter(|length| *length > 0).map(|_| String::from_utf8_lossy(&answer).into_owned())
	}

	/// Whether standard output takes no more.
	pub fn failed(&self) -> bool {
		self.failure.is_some()
	}

	/// Ends the output. Whatever went wrong with it.
	pub fn close(mut self) -> Result<(), io::Error> {
		let flushed = self.out.flush();
		self.note(flushed);
		self.failure.map_or(Ok(()), Err)
	}

	fn note(&mut self, written: io::Result<()>) {
		if let Err(error) = written {
			self.failure.get_or_insert(error);
		}
	}
}

impl Write for Console {
	fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
		self.say(bytes);
		Ok(bytes.len())
	}

	fn flush(&mut self) -> io::Result<()> {
		Ok(())
	}
}

/// A name without what a terminal would take for a command.
pub fn shown(name: &str) -> String {
	let mut text = String::with_capacity(name.len());
	for c in name.chars() {
		match u8::try_from(c) {
			Ok(byte @ ..32) => text.extend(['^', char::from(byte + 64)]),
			_ => text.push(c),
		}
	}
	text
}

/// A name in the column that names have in most messages. Counted in bytes, as in C.
pub fn column(name: &str) -> String {
	let mut text = shown(name);
	text.extend(std::iter::repeat_n(' ', 22usize.saturating_sub(text.len())));
	text
}

/// The ending of the word for `count` things.
pub fn plural(count: u64) -> &'static str {
	if count == 1 { "" } else { "s" }
}
