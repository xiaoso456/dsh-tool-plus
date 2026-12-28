//! The files one after another, as if they were one, without what `-s` skips and
//! no further than `-n` allows.

use std::{
	collections::VecDeque,
	fs::File,
	io::{self, Read, Seek, SeekFrom},
};

use super::FAILED;
use crate::host::{Host, strerror};

pub struct Input<'a> {
	host: &'a mut Host,
	files: VecDeque<String>,
	current: Option<Open>,
	/// What `-s` still has to skip.
	skip: u64,
	skipped: u64,
	/// What `-n` still allows.
	left: Option<u64>,
	opened: bool,
	failed: bool,
}

struct Open {
	name: String,
	/// Standard input, if there is none.
	file: Option<File>,
}

/// `-` is standard input.
const STDIN: &str = "-";

impl<'a> Input<'a> {
	/// Without files, standard input is read.
	pub fn new(host: &'a mut Host, files: Vec<String>, skip: u64, length: Option<u64>) -> Self {
		let mut files = VecDeque::from(files);
		if files.is_empty() {
			files.push_back(STDIN.into());
		}
		Self { host, files, current: None, skip, skipped: 0, left: length, opened: false, failed: false }
	}

	/// The offset of the first byte. It is known once something was read.
	pub fn start(&self) -> u64 {
		self.skipped
	}

	/// Whether a file could not be opened.
	pub fn failed(&self) -> bool {
		self.failed
	}

	/// Reads what there is at the moment. 0 is the end of everything.
	pub fn read(&mut self, buffer: &mut [u8]) -> Result<usize, String> {
		let most = self.left.map_or(buffer.len(), |left| usize::try_from(left).unwrap_or(usize::MAX).min(buffer.len()));
		if self.left == Some(0) {
			return Ok(0);
		}
		loop {
			let Some(open) = &mut self.current else {
				if self.open_next()? {
					continue;
				}
				return Ok(0);
			};
			let result = match &mut open.file {
				Some(file) => file.read(&mut buffer[..most]),
				None => self.host.stdin.read(&mut buffer[..most]),
			};
			match result {
				Ok(0) => self.current = None,
				Ok(read) => {
					self.left = self.left.map(|left| left - read as u64);
					return Ok(read);
				},
				Err(error) if error.kind() == io::ErrorKind::Interrupted => {},
				// What was read is shown, and the other files too.
				Err(error) => {
					let message = format!("{}: {}", open.name, strerror(&error));
					self.current = None;
					self.host.error(message, FAILED);
				},
			}
		}
	}

	/// Opens the next file that something is left of. `false` if there is none.
	fn open_next(&mut self) -> Result<bool, String> {
		while let Some(name) = self.files.pop_front() {
			let open = if name == STDIN {
				Open { name: "stdin".into(), file: None }
			} else {
				match self.open(&name) {
					Ok(file) => Open { name, file: Some(file) },
					Err(error) => {
						self.host.error(format!("{name}: {}", strerror(&error)), FAILED);
						// To Linux a directory can be opened, it only cannot be read.
						let directory = error.kind() == io::ErrorKind::IsADirectory;
						self.opened |= directory;
						self.failed |= !directory;
						continue;
					},
				}
			};
			self.opened = true;
			self.current = Some(open);
			if self.skip > 0 {
				self.skip().map_err(|(name, error)| format!("{name}: {}", strerror(&error)))?;
			}
			if self.current.is_some() {
				return Ok(true);
			}
		}
		if !self.opened {
			return Err("all input file arguments failed".into());
		}
		Ok(false)
	}

	fn open(&self, name: &str) -> io::Result<File> {
		let path = self.host.resolve(name);
		if path.is_dir() {
			return Err(io::ErrorKind::IsADirectory.into());
		}
		File::open(path)
	}

	/// Skips what `-s` says, or all of the current file if it is shorter.
	fn skip(&mut self) -> Result<(), (String, io::Error)> {
		let Some(open) = &mut self.current else { return Ok(()) };
		let size = match &open.file {
			Some(file) => file.metadata().ok().filter(std::fs::Metadata::is_file).map(|metadata| metadata.len()),
			None => None,
		};
		if let Some(size) = size.filter(|&size| self.skip > size) {
			self.skip -= size;
			self.skipped += size;
			self.current = None;
			return Ok(());
		}
		let seeks = match &mut open.file {
			Some(file) => file.seek(SeekFrom::Start(self.skip)).is_ok(),
			None => self.host.seek_stdin(self.skip),
		};
		if !seeks {
			// A pipe can only be read.
			let rest = match &mut open.file {
				Some(file) => io::copy(&mut file.take(self.skip), &mut io::sink()),
				None => io::copy(&mut (&mut self.host.stdin).take(self.skip), &mut io::sink()),
			};
			rest.map_err(|error| (open.name.clone(), error))?;
		}
		self.skipped += self.skip;
		self.skip = 0;
		Ok(())
	}
}
