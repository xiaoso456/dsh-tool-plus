//! What zip says, on the terminal and in its log, and how it fails.

use std::{
	fs::{File, OpenOptions},
	io::{self, Write},
};

use chrono::Local;

use crate::host::{OutputStream, strerror};

/// The codes zip ends with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum Code {
	Format = 3,
	Comment = 7,
	Test = 8,
	Aborted = 9,
	Temporary = 10,
	Read = 11,
	Nothing = 12,
	NoArchive = 13,
	Write = 14,
	Create = 15,
	Arguments = 16,
	Open = 18,
	Unsupported = 19,
}

impl Code {
	fn describe(self) -> &'static str {
		match self {
			Self::Format => "Zip file structure invalid",
			Self::Comment => "Invalid comment format",
			Self::Test => "Zip file invalid, could not spawn unzip, or wrong unzip",
			Self::Aborted => "Interrupted",
			Self::Temporary => "Temporary file failure",
			Self::Read => "Input file read failure",
			Self::Nothing => "Nothing to do!",
			Self::NoArchive => "Missing or empty zip file",
			Self::Write => "Output file write failure",
			Self::Create => "Could not create output file",
			Self::Arguments => "Invalid command arguments",
			Self::Open => "File not found or no read permission",
			Self::Unsupported => "Not supported",
		}
	}
}

/// What ends the work.
#[derive(Debug)]
pub struct Fault {
	pub code: Code,
	about: String,
	cause: Option<String>,
}

impl Fault {
	pub fn new(code: Code, about: impl Into<String>) -> Self {
		Self { code, about: about.into(), cause: None }
	}

	pub fn io(code: Code, about: impl Into<String>, error: &io::Error) -> Self {
		Self { cause: Some(strerror(error)), ..Self::new(code, about) }
	}

	pub fn arguments(about: impl Into<String>) -> Self {
		Self::new(Code::Arguments, about)
	}
}

struct Log {
	file: File,
	/// Also what is done with every entry.
	everything: bool,
	line_open: bool,
}

pub struct Console {
	out: OutputStream,
	pub quiet: bool,
	line_open: bool,
	log: Option<Log>,
	/// Somebody may be waiting for the end of a line.
	interactive: bool,
}

impl Console {
	pub fn new() -> Self {
		let out = OutputStream::Stdout;
		let interactive = out.is_terminal();
		Self { out, quiet: false, line_open: false, log: None, interactive }
	}

	/// Leaves standard output to the archive.
	pub fn move_to_stderr(&mut self) {
		self.out = OutputStream::Stderr;
		self.interactive = self.out.is_terminal();
	}

	/// Messages have nowhere to go if this fails.
	fn put(&mut self, text: &str) {
		let _ = self.out.write_all(text.as_bytes());
		if self.interactive {
			let _ = self.out.flush();
		}
	}

	fn put_in_log(&mut self, text: &str) {
		if let Some(log) = &mut self.log {
			let _ = log.file.write_all(text.as_bytes());
		}
	}

	pub fn open_log(&mut self, path: &str, append: bool, everything: bool, command: &[String]) -> Result<(), Fault> {
		let name = path.rsplit('/').next().unwrap_or(path);
		let path = if name.contains('.') { path.to_owned() } else { format!("{path}.log") };
		let mut options = OpenOptions::new();
		options.create(true).append(append).write(true).truncate(!append);
		let file = options.open(&path).map_err(|_| Fault::arguments(format!("could not open logfile '{path}'")))?;
		self.log = Some(Log { file, everything, line_open: false });
		let quote = |arg: &String| if arg.contains(char::is_whitespace) { format!("\"{arg}\"") } else { arg.clone() };
		let command: Vec<_> = command.iter().map(quote).collect();
		let now = Local::now().format("%a %b %e %H:%M:%S %Y");
		self.put_in_log(&format!("---------\nZip log opened {now}\ncommand line arguments:\n {}\n\n", command.join(" ")));
		Ok(())
	}

	/// Part of the line about an entry.
	pub fn part(&mut self, text: &str) {
		if !self.quiet {
			self.put(text);
			self.line_open = !text.ends_with('\n');
		}
		if let Some(log) = self.log.as_mut().filter(|log| log.everything) {
			let _ = log.file.write_all(text.as_bytes());
			log.line_open = !text.ends_with('\n');
		}
	}

	/// Part of a line that is of no use in a log.
	pub fn part_on_screen(&mut self, text: &str) {
		if !self.quiet {
			self.put(text);
			self.line_open = !text.ends_with('\n');
		}
	}

	fn end_lines(&mut self) {
		if std::mem::take(&mut self.line_open) {
			self.put("\n");
		}
		if self.log.as_mut().is_some_and(|log| std::mem::take(&mut log.line_open)) {
			self.put_in_log("\n");
		}
	}

	/// A line of its own, on the terminal and in the log.
	pub fn line(&mut self, text: &str) {
		self.end_lines();
		if !self.quiet {
			self.put(&format!("{text}\n"));
		}
		self.put_in_log(&format!("{text}\n"));
	}

	pub fn line_on_screen(&mut self, text: &str) {
		self.end_lines();
		if !self.quiet {
			self.put(&format!("{text}\n"));
		}
	}

	/// What was asked for as such, so it is said even when quiet.
	pub fn answer(&mut self, text: &str) {
		self.end_lines();
		self.put(&format!("{text}\n"));
		self.put_in_log(&format!("{text}\n"));
	}

	pub fn warn(&mut self, message: &str) {
		self.line(&format!("\tzip warning: {message}"));
	}

	pub fn fail(&mut self, fault: &Fault) -> i32 {
		self.end_lines();
		let cause = fault.cause.as_ref().map(|cause| format!("zip I/O error: {cause}")).unwrap_or_default();
		self.answer(&format!("{cause}\nzip error: {} ({})", fault.code.describe(), fault.about));
		fault.code as i32
	}

	pub fn close_log(&mut self, entries: u64, bytes: u64) {
		let now = Local::now().format("%a %b %e %H:%M:%S %Y");
		self.put_in_log(&format!("\nTotal {entries} entries ({} bytes)\nDone {now}\n", number(bytes)));
	}
}

/// A number of bytes in four characters.
pub fn number(mut value: u64) -> String {
	let mut unit = 0;
	while value >= 10240 {
		value >>= 10;
		unit += 1;
	}
	let mut digits = value.to_string();
	if value >= 1000 {
		value = value * 10 / 1024;
		unit += 1;
		digits = format!("{}.{}", value / 10, value % 10);
	}
	format!("{digits}{}", ["", "K", "M", "G", "T"].get(unit).copied().unwrap_or("?"))
}

/// The size that a number with a unit means, as in `64k`.
pub fn read_number(text: &str) -> Option<u64> {
	let digits = text.trim_end_matches(|c: char| c.is_ascii_alphabetic());
	let shift = match text[digits.len()..].to_ascii_lowercase().as_str() {
		"" => 0,
		"k" => 10,
		"m" => 20,
		"g" => 30,
		"t" => 40,
		_ => return None,
	};
	digits.parse::<u64>().ok()?.checked_mul(1 << shift)
}

/// How much smaller something got, in percent.
pub fn percent(before: u64, after: u64) -> i64 {
	if before == 0 {
		return 0;
	}
	let saved = i128::from(before) - i128::from(after);
	i64::try_from((200 * saved / i128::from(before) + 1) / 2).unwrap_or(0)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn numbers_take_four_characters() {
		let cases = [(0, "0"), (460, "460"), (999, "999"), (1000, "0.9K"), (1536, "1.5K"), (10240, "10K"), (3_000_000, "2.8M")];
		for (value, text) in cases {
			assert_eq!(number(value), text);
		}
	}

	#[test]
	fn units_are_read() {
		assert_eq!(read_number("64k"), Some(65536));
		assert_eq!(read_number("2M"), Some(2 << 20));
		assert_eq!(read_number("0"), Some(0));
		for bad in ["", "k", "1x", "-1", "99999999999999t"] {
			assert_eq!(read_number(bad), None, "{bad}");
		}
	}

	#[test]
	fn savings_are_rounded() {
		assert_eq!([percent(460, 27), percent(100, 7), percent(0, 0), percent(10, 10)], [94, 93, 0, 0]);
	}
}
