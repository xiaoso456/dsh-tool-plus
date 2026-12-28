//! Tells the compressed formats apart and decodes them.

mod bits;
mod deflate;
mod lzh;
mod lzw;
mod pack;
mod stream;

use std::io::{self, Write};

pub use stream::Input;
use stream::Output;

/// Why a file could not be decoded.
#[derive(Debug)]
pub enum Fault {
	Read(io::Error),
	Write(io::Error),
	Truncated,
	Unknown,
	Format,
	Sums { crc: bool, length: bool },
	/// The rest of a sentence that starts with the name of the file.
	Unsupported(String),
}

/// What is odd about a file that was decoded all the same.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Oddity {
	TrailingGarbage,
	MoreZipEntries,
}

/// What a file says about the one it was made from.
#[derive(Clone, Debug, Default)]
pub struct Stored {
	pub name: Option<Vec<u8>>,
	/// Seconds since 1970.
	pub time: Option<u32>,
}

pub enum Format {
	Gzip(Stored),
	Compress,
	Pack,
	Lzh,
	Zip(deflate::ZipEntry),
	/// Not compressed: to be copied.
	Plain,
}

impl Format {
	/// The name `--list` has for it.
	pub fn method(&self) -> &'static str {
		match self {
			Self::Gzip(_) | Self::Zip(_) => "defla",
			Self::Compress => "compr",
			Self::Pack => "pack",
			Self::Lzh => "lzh",
			Self::Plain => "store",
		}
	}

	pub fn stored(&self) -> Stored {
		match self {
			Self::Gzip(stored) => stored.clone(),
			_ => Stored::default(),
		}
	}
}

/// Reads up to where the data starts. With `lenient`, what no format fits is plain.
pub fn read_format(input: &mut Input, lenient: bool) -> Result<Format, Fault> {
	let start = input.peek(4)?;
	let magic = start.first_chunk::<2>().copied();
	if magic.is_some_and(|magic| [deflate::GZIP_MAGIC, deflate::OLD_GZIP_MAGIC].contains(&magic)) {
		return deflate::read_gzip_header(input).map(Format::Gzip);
	}
	if start == deflate::ZIP_MAGIC {
		return deflate::read_zip_header(input).map(Format::Zip);
	}
	let format = match magic {
		Some([0x1f, 0x9d]) => Format::Compress,
		Some([0x1f, 0x1e]) => Format::Pack,
		Some([0x1f, 0xa0]) => Format::Lzh,
		_ if lenient => return Ok(Format::Plain),
		Some(_) => return Err(Fault::Unknown),
		None => return Err(Fault::Truncated),
	};
	input.skip(2);
	Ok(format)
}

pub struct Decoded {
	/// Of the last member; only DEFLATE data has one.
	pub crc: Option<u32>,
	pub read: u64,
	pub written: u64,
	/// Bytes around the data, for the ratio. Not counted for several members.
	pub overhead: u64,
	pub oddity: Option<Oddity>,
}

/// What comes after a member.
enum Next {
	Member(Format),
	End(Option<Oddity>),
}

fn read_next(input: &mut Input, lenient: bool) -> Result<Next, Fault> {
	if lenient {
		return Ok(if input.available()?.is_empty() { Next::End(None) } else { Next::Member(read_format(input, true)?) });
	}
	// Files copied from tapes end in zeros.
	let end = input.taken();
	while input.available()?.first() == Some(&0) {
		input.skip(1);
	}
	if input.available()?.is_empty() {
		return Ok(Next::End(None));
	}
	let padded = input.taken() > end;
	match read_format(input, false) {
		Err(Fault::Truncated) if padded && input.peek(2)?.len() < 2 => Ok(Next::End(Some(Oddity::TrailingGarbage))),
		Err(Fault::Unknown) => Ok(Next::End(Some(Oddity::TrailingGarbage))),
		other => other.map(Next::Member),
	}
}

fn copy(input: &mut Input, output: &mut Output) -> Result<(), Fault> {
	loop {
		let data = input.available()?;
		if data.is_empty() {
			return Ok(());
		}
		output.write(data)?;
		let count = data.len();
		input.skip(count);
	}
}

/// Decodes everything after what [`read_format`] took.
pub fn decode(first: Format, input: &mut Input, to: &mut dyn Write, lenient: bool) -> Result<Decoded, Fault> {
	let mut output = Output::new(to);
	let mut done = Decoded { crc: None, read: 0, written: 0, overhead: 0, oddity: None };
	let header = input.taken();
	let result = decode_members(first, input, &mut output, lenient, &mut done);
	// What was decoded before an error is of use too.
	output.flush()?;
	result?;
	if done.overhead > 0 {
		done.overhead += header;
	}
	done.read = input.taken();
	Ok(done)
}

fn decode_members(
	first: Format,
	input: &mut Input,
	output: &mut Output,
	lenient: bool,
	done: &mut Decoded,
) -> Result<(), Fault> {
	let mut format = first;
	let mut members = 0;
	loop {
		members += 1;
		done.overhead = 0;
		let ends_here = match format {
			Format::Gzip(_) => {
				let (crc, written) = deflate::decode_gzip(input, output)?;
				done.crc = Some(crc);
				done.written += written;
				done.overhead = if members == 1 { 8 } else { 0 };
				false
			},
			Format::Zip(entry) => {
				let (crc, written) = deflate::decode_zip(entry, input, output)?;
				done.crc = Some(crc);
				done.written += written;
				if input.peek(4)? == deflate::ZIP_MAGIC {
					done.oddity = Some(Oddity::MoreZipEntries);
				}
				true
			},
			Format::Pack => {
				done.written += pack::decode(input, output)?;
				false
			},
			Format::Compress => lzw::decode(input, output).map(|()| true)?,
			Format::Lzh => lzh::decode(input, output).map(|()| true)?,
			Format::Plain => copy(input, output).map(|()| true)?,
		};
		if ends_here {
			done.written += output.finish_member()?.1;
			// `--list` measures the whole file.
			while !input.available()?.is_empty() {
				let count = input.available()?.len();
				input.skip(count);
			}
			return Ok(());
		}
		match read_next(input, lenient)? {
			Next::Member(next) => format = next,
			Next::End(oddity) => {
				done.oddity = oddity;
				return Ok(());
			},
		}
	}
}
