//! A file whose end is kept in memory, where most of what is changed again is:
//! the header of the entry at hand, and the entry itself if it is taken back.

use std::{
	cell::RefCell,
	fs::File,
	io::{self, Seek, SeekFrom, Write},
	rc::Rc,
};

const MOST: usize = 1 << 20;

struct Tail {
	file: File,
	/// Where the part in memory begins; the file has all before it.
	start: u64,
	kept: Vec<u8>,
	position: u64,
}

impl Tail {
	fn end(&self) -> u64 {
		self.start + self.kept.len() as u64
	}

	fn write_out(&mut self) -> io::Result<()> {
		self.file.seek(SeekFrom::Start(self.start))?;
		self.file.write_all(&self.kept)?;
		self.start = self.end();
		self.kept.clear();
		Ok(())
	}

	fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
		let count = if self.position < self.start {
			let before = usize::try_from(self.start - self.position).unwrap_or(usize::MAX);
			self.file.seek(SeekFrom::Start(self.position))?;
			self.file.write(&bytes[..bytes.len().min(before)])?
		} else {
			if self.kept.len() >= MOST && self.position == self.end() {
				self.write_out()?;
			}
			let at = usize::try_from(self.position - self.start).map_err(io::Error::other)?;
			let end = at + bytes.len();
			if self.kept.len() < end {
				self.kept.resize(end, 0);
			}
			self.kept[at..end].copy_from_slice(bytes);
			bytes.len()
		};
		self.position += count as u64;
		Ok(count)
	}
}

/// Clones share the file and the position in it.
#[derive(Clone)]
pub struct TailFile(Rc<RefCell<Tail>>);

impl TailFile {
	/// Goes on at the position of `file`, which has to be its end.
	pub fn new(mut file: File) -> io::Result<Self> {
		let start = file.stream_position()?;
		Ok(Self(Rc::new(RefCell::new(Tail { file, start, kept: Vec::new(), position: start }))))
	}

	pub fn position(&self) -> u64 {
		self.0.borrow().position
	}

	/// Drops what is behind `length`, and goes on there.
	pub fn cut(&self, length: u64) -> io::Result<()> {
		let mut tail = self.0.borrow_mut();
		if length < tail.start {
			tail.file.set_len(length)?;
			tail.start = length;
		}
		let kept = usize::try_from(length - tail.start).map_err(io::Error::other)?;
		tail.kept.truncate(kept);
		tail.position = length;
		Ok(())
	}
}

impl Write for TailFile {
	fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
		self.0.borrow_mut().write(bytes)
	}

	fn flush(&mut self) -> io::Result<()> {
		let mut tail = self.0.borrow_mut();
		tail.write_out()?;
		tail.file.flush()
	}
}

impl Seek for TailFile {
	fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
		let mut tail = self.0.borrow_mut();
		let position = match to {
			SeekFrom::Start(position) => Some(position),
			SeekFrom::End(offset) => tail.end().checked_add_signed(offset),
			SeekFrom::Current(offset) => tail.position.checked_add_signed(offset),
		};
		tail.position = position.ok_or(io::ErrorKind::InvalidInput)?;
		Ok(tail.position)
	}
}

#[cfg(test)]
mod tests {
	use std::io::Read;

	use super::*;

	/// The same steps on a plain file have to give the same bytes.
	#[test]
	fn is_like_the_file_itself() {
		let mut plain = tempfile::tempfile().unwrap();
		let mut below = tempfile::tempfile().unwrap();
		plain.write_all(b"prefix").unwrap();
		below.write_all(b"prefix").unwrap();
		let mut tail = TailFile::new(below.try_clone().unwrap()).unwrap();
		let mut step = |bytes: &[u8], back_to: u64| {
			for file in [&mut plain as &mut dyn WriteSeek, &mut tail] {
				file.write_all(bytes).unwrap();
				file.seek(SeekFrom::Start(back_to)).unwrap();
				file.write_all(b"patched").unwrap();
				file.seek(SeekFrom::End(0)).unwrap();
			}
			assert_eq!(plain.stream_position().unwrap(), tail.position());
		};
		step(b"some bytes in memory", 8);
		step(&vec![1; MOST], 20);
		step(&vec![2; 3 * MOST], 30);
		// Over the edge between what is in the file and what is in memory.
		step(b"", 6 + 20 + MOST as u64 - 3);
		step(&[3; 100], 0);
		for length in [4 * MOST as u64, 2 * MOST as u64, 10] {
			tail.cut(length).unwrap();
			plain.set_len(length).unwrap();
			plain.seek(SeekFrom::End(0)).unwrap();
			for file in [&mut plain as &mut dyn WriteSeek, &mut tail] {
				file.write_all(b"after the cut").unwrap();
			}
		}
		tail.flush().unwrap();
		let read = |file: &mut File| {
			let mut bytes = Vec::new();
			file.seek(SeekFrom::Start(0)).unwrap();
			file.read_to_end(&mut bytes).unwrap();
			bytes
		};
		assert!(read(&mut plain) == read(&mut below));
	}

	trait WriteSeek: Write + Seek {}
	impl<T: Write + Seek> WriteSeek for T {}
}
