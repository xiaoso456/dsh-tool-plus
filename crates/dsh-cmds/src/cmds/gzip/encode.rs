//! Writes gzip data (RFC 1952).

use std::{
	collections::VecDeque,
	io::{self, Read, Write},
};

use flate2::{Compression, GzBuilder, write::GzEncoder};

use super::decode::Stored;

/// What the header names as the system: Unix, as on Linux, so that the same
/// input gives the same bytes everywhere.
const UNIX: u8 = 3;
const HEADER_AND_TRAILER: u64 = 18;

pub struct Encoded {
	pub read: u64,
	pub written: u64,
	/// Bytes around the data.
	pub overhead: u64,
}

pub enum Fault {
	Read(io::Error),
	Write(io::Error),
}

struct Counted<'a> {
	to: &'a mut dyn Write,
	count: u64,
}

impl Write for Counted<'_> {
	fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
		let written = self.to.write(bytes)?;
		self.count += written as u64;
		Ok(written)
	}

	fn flush(&mut self) -> io::Result<()> {
		self.to.flush()
	}
}

/// Finds places to start over that depend on nothing but the bytes before them,
/// so that after a change the output becomes the same again.
struct Rsyncable {
	window: VecDeque<u8>,
	sum: u32,
}

impl Rsyncable {
	const WINDOW: usize = 4096;
	/// Not zero, which long runs of one byte add up to.
	const TARGET: u32 = Self::WINDOW as u32 / 2;

	fn new() -> Self {
		Self { window: VecDeque::with_capacity(Self::WINDOW), sum: 0 }
	}

	/// How many of the bytes go before the next such place, if there is one.
	fn find(&mut self, bytes: &[u8]) -> Option<usize> {
		for (at, byte) in bytes.iter().enumerate() {
			if self.window.len() == Self::WINDOW {
				self.sum -= u32::from(self.window.pop_front().unwrap_or_default());
			}
			self.window.push_back(*byte);
			self.sum += u32::from(*byte);
			if self.window.len() == Self::WINDOW && self.sum % Self::WINDOW as u32 == Self::TARGET {
				return Some(at + 1);
			}
		}
		None
	}
}

fn write_syncing(encoder: &mut GzEncoder<Counted>, places: &mut Rsyncable, mut bytes: &[u8]) -> io::Result<()> {
	while let Some(at) = places.find(bytes) {
		encoder.write_all(&bytes[..at])?;
		encoder.flush()?;
		bytes = &bytes[at..];
	}
	encoder.write_all(bytes)
}

pub fn encode(
	from: &mut dyn Read,
	to: &mut dyn Write,
	stored: Stored,
	level: u32,
	rsyncable: bool,
) -> Result<Encoded, Fault> {
	let mut builder = GzBuilder::new().operating_system(UNIX).mtime(stored.time.unwrap_or(0));
	let mut overhead = HEADER_AND_TRAILER;
	if let Some(name) = stored.name {
		overhead += name.len() as u64 + 1;
		builder = builder.filename(name);
	}
	let mut encoder = builder.write(Counted { to, count: 0 }, Compression::new(level));
	let mut places = rsyncable.then(Rsyncable::new);
	let mut buffer = vec![0; 1 << 16];
	let mut read = 0;
	loop {
		let count = match from.read(&mut buffer) {
			Ok(0) => break,
			Ok(count) => count,
			Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
			Err(error) => return Err(Fault::Read(error)),
		};
		read += count as u64;
		match &mut places {
			Some(places) => write_syncing(&mut encoder, places, &buffer[..count]),
			None => encoder.write_all(&buffer[..count]),
		}
		.map_err(Fault::Write)?;
	}
	let written = encoder.finish().map_err(Fault::Write)?.count;
	Ok(Encoded { read, written, overhead })
}
