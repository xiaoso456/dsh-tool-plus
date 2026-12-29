//! Where the data of a member goes, and what is done to it on the way.

use std::{
	fs::File,
	io::{self, Read, Write},
};

use super::console::Console;

/// Turns the line ends of all systems into those of Linux.
struct Lines {
	/// The last block ended with a carriage return, which may belong to a line feed.
	after_return: bool,
	text: Vec<u8>,
}

impl Lines {
	fn convert(&mut self, block: &[u8]) -> &[u8] {
		const END_OF_FILE: u8 = 0x1a;
		self.text.clear();
		for byte in block {
			let after_return = std::mem::replace(&mut self.after_return, *byte == b'\r');
			match *byte {
				b'\n' if after_return => {},
				b'\r' | b'\n' => self.text.push(b'\n'),
				// The last thing in many texts from DOS.
				END_OF_FILE => {},
				byte => self.text.push(byte),
			}
		}
		&self.text
	}
}

/// Of all systems.
const LONGEST_PATH: usize = 1 << 16;

pub enum Sink<'a> {
	File(&'a mut File),
	Console(&'a mut Console),
	/// For symbolic links, whose data is needed later.
	Kept(&'a mut File, &'a mut Vec<u8>),
	Nowhere,
}

impl Sink<'_> {
	fn put(&mut self, bytes: &[u8]) -> io::Result<()> {
		match self {
			Self::File(file) => file.write_all(bytes),
			Self::Console(console) => {
				console.say(bytes);
				if console.failed() { Err(io::ErrorKind::WriteZero.into()) } else { Ok(()) }
			},
			Self::Kept(file, kept) => {
				// Whatever is longer is no path.
				if kept.len() < LONGEST_PATH {
					kept.extend_from_slice(bytes);
				}
				file.write_all(bytes)
			},
			Self::Nowhere => Ok(()),
		}
	}
}

/// How it went.
pub struct Copied {
	pub checksum: u32,
	/// The data makes no sense.
	pub broken: bool,
	/// It could not be written.
	pub full: bool,
}

pub fn copy(source: &mut dyn Read, sink: &mut Sink, convert: bool) -> Copied {
	let mut lines = convert.then(|| Lines { after_return: false, text: Vec::new() });
	let mut checksum = crc32fast::Hasher::new();
	let mut buffer = vec![0; 1 << 16];
	let (mut broken, mut full) = (false, false);
	loop {
		let block = match source.read(&mut buffer) {
			Ok(0) => break,
			Ok(count) => &buffer[..count],
			Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
			Err(_) => {
				broken = true;
				break;
			},
		};
		checksum.update(block);
		let block = lines.as_mut().map_or(block, |lines| lines.convert(block));
		if sink.put(block).is_err() {
			full = true;
			break;
		}
	}
	Copied { checksum: checksum.finalize(), broken, full }
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn all_line_ends_become_one() {
		let whole = b"a\r\nb\rc\nd\r\r\n\ne\x1a";
		for at in 0..whole.len() {
			let mut lines = Lines { after_return: false, text: Vec::new() };
			let mut text = lines.convert(&whole[..at]).to_vec();
			text.extend_from_slice(lines.convert(&whole[at..]));
			assert_eq!(text, b"a\nb\nc\nd\n\n\ne", "split at {at}");
		}
	}
}
