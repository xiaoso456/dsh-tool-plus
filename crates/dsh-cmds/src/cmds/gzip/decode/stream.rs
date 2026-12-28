//! The two ends every decoder works between.

use std::io::{self, Read, Write};

use flate2::Crc;

use super::Fault;

const CHUNK: usize = 1 << 16;

/// Input that can be looked at before it is taken.
pub struct Input<'a> {
	from: Box<dyn Read + 'a>,
	buffer: Vec<u8>,
	start: usize,
	taken: u64,
}

impl<'a> Input<'a> {
	pub fn new(from: Box<dyn Read + 'a>) -> Self {
		Self { from, buffer: Vec::new(), start: 0, taken: 0 }
	}

	/// Up to `count` bytes, fewer only at the end of the input.
	pub fn peek(&mut self, count: usize) -> Result<&[u8], Fault> {
		while self.buffer.len() - self.start < count && self.read_more()? {}
		let available = &self.buffer[self.start..];
		Ok(&available[..available.len().min(count)])
	}

	/// What there is without waiting for more than one read; empty at the end.
	pub fn available(&mut self) -> Result<&[u8], Fault> {
		if self.start == self.buffer.len() {
			self.read_more()?;
		}
		Ok(&self.buffer[self.start..])
	}

	fn read_more(&mut self) -> Result<bool, Fault> {
		self.buffer.drain(..self.start);
		self.start = 0;
		let filled = self.buffer.len();
		self.buffer.resize(filled + CHUNK, 0);
		let read = loop {
			match self.from.read(&mut self.buffer[filled..]) {
				Err(error) if error.kind() == io::ErrorKind::Interrupted => {},
				other => break other,
			}
		};
		self.buffer.truncate(filled + *read.as_ref().unwrap_or(&0));
		read.map(|count| count > 0).map_err(Fault::Read)
	}

	pub fn skip(&mut self, count: usize) {
		self.start += count;
		self.taken += count as u64;
	}

	pub fn byte(&mut self) -> Result<u8, Fault> {
		let byte = *self.available()?.first().ok_or(Fault::Truncated)?;
		self.skip(1);
		Ok(byte)
	}

	pub fn bytes<const N: usize>(&mut self) -> Result<[u8; N], Fault> {
		let bytes = self.peek(N)?.try_into().map_err(|_| Fault::Truncated)?;
		self.skip(N);
		Ok(bytes)
	}

	/// How many bytes were taken so far.
	pub fn taken(&self) -> u64 {
		self.taken
	}
}

/// Output that knows its length and checksum.
pub struct Output<'a> {
	to: &'a mut dyn Write,
	buffer: Vec<u8>,
	crc: Crc,
	written: u64,
}

impl<'a> Output<'a> {
	pub fn new(to: &'a mut dyn Write) -> Self {
		Self { to, buffer: Vec::with_capacity(CHUNK), crc: Crc::new(), written: 0 }
	}

	pub fn push(&mut self, byte: u8) -> Result<(), Fault> {
		self.buffer.push(byte);
		if self.buffer.len() >= CHUNK { self.flush() } else { Ok(()) }
	}

	pub fn write(&mut self, bytes: &[u8]) -> Result<(), Fault> {
		self.flush()?;
		self.crc.update(bytes);
		self.written += bytes.len() as u64;
		self.to.write_all(bytes).map_err(Fault::Write)
	}

	pub fn flush(&mut self) -> Result<(), Fault> {
		self.crc.update(&self.buffer);
		self.written += self.buffer.len() as u64;
		let result = self.to.write_all(&self.buffer).map_err(Fault::Write);
		self.buffer.clear();
		result
	}

	/// Checksum and length since the last call. A file may have several members.
	pub fn finish_member(&mut self) -> Result<(u32, u64), Fault> {
		self.flush()?;
		let sums = (self.crc.sum(), std::mem::take(&mut self.written));
		self.crc.reset();
		Ok(sums)
	}
}
