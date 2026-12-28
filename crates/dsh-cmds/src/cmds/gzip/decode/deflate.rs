//! The formats around DEFLATE data: gzip (RFC 1952) and an entry of a zip file.

use flate2::{Crc, Decompress, FlushDecompress, Status};

use super::{Fault, Stored, stream::{Input, Output}};

pub const GZIP_MAGIC: [u8; 2] = [0x1f, 0x8b];
pub const OLD_GZIP_MAGIC: [u8; 2] = [0x1f, 0x9e];
pub const ZIP_MAGIC: [u8; 4] = *b"PK\x03\x04";
const ZIP_DESCRIPTOR_MAGIC: [u8; 4] = *b"PK\x07\x08";

const HEADER_CRC: u8 = 1 << 1;
const EXTRA: u8 = 1 << 2;
const NAME: u8 = 1 << 3;
const COMMENT: u8 = 1 << 4;
const ENCRYPTED: u8 = 1 << 5;
const RESERVED: u8 = 0xc0;

/// Takes header bytes and keeps the checksum some headers end with.
struct Header<'a, 'b> {
	input: &'a mut Input<'b>,
	crc: Crc,
}

impl Header<'_, '_> {
	fn take<const N: usize>(&mut self) -> Result<[u8; N], Fault> {
		let bytes = self.input.bytes()?;
		self.crc.update(&bytes);
		Ok(bytes)
	}

	fn skip(&mut self, count: u16) -> Result<(), Fault> {
		(0..count).try_for_each(|_| self.take::<1>().map(drop))
	}

	fn text(&mut self) -> Result<Vec<u8>, Fault> {
		let mut text = Vec::new();
		loop {
			match self.take()? {
				[0] => return Ok(text),
				[byte] => text.push(byte),
			}
		}
	}
}

pub fn read_gzip_header(input: &mut Input) -> Result<Stored, Fault> {
	let mut header = Header { input, crc: Crc::new() };
	let [_, _, method, flags] = header.take()?;
	if method != 8 {
		return Err(Fault::Unsupported(format!(": unknown method {method} -- not supported")));
	}
	if flags & ENCRYPTED != 0 {
		return Err(Fault::Unsupported(" is encrypted -- not supported".into()));
	}
	if flags & RESERVED != 0 {
		return Err(Fault::Unsupported(format!(" has flags 0x{flags:x} -- not supported")));
	}
	let time = u32::from_le_bytes(header.take()?);
	header.skip(2)?;
	if flags & EXTRA != 0 {
		let length = u16::from_le_bytes(header.take()?);
		header.skip(length)?;
	}
	let name = if flags & NAME != 0 { Some(header.text()?) } else { None };
	if flags & COMMENT != 0 {
		header.text()?;
	}
	if flags & HEADER_CRC != 0 {
		let computed = header.crc.sum() as u16;
		let stored = u16::from_le_bytes(header.input.bytes()?);
		if stored != computed {
			return Err(Fault::Unsupported(format!(": header checksum 0x{stored:04x} != computed checksum 0x{computed:04x}")));
		}
	}
	Ok(Stored { name, time: Some(time).filter(|time| *time != 0) })
}

fn inflate(input: &mut Input, output: &mut Output) -> Result<(), Fault> {
	let mut state = Decompress::new(false);
	let mut text = vec![0; 1 << 16];
	loop {
		let data = input.available()?;
		let at_end = data.is_empty();
		let (taken, written) = (state.total_in(), state.total_out());
		let status = state.decompress(data, &mut text, FlushDecompress::None).map_err(|_| Fault::Format)?;
		input.skip((state.total_in() - taken) as usize);
		let count = (state.total_out() - written) as usize;
		output.write(&text[..count])?;
		match status {
			Status::StreamEnd => return Ok(()),
			_ if at_end && count == 0 => return Err(Fault::Truncated),
			_ => {},
		}
	}
}

fn compare(sums: (u32, u64), crc: u32, length: u32) -> Result<u32, Fault> {
	let (wrong_crc, wrong_length) = (sums.0 != crc, sums.1 as u32 != length);
	if wrong_crc || wrong_length { Err(Fault::Sums { crc: wrong_crc, length: wrong_length }) } else { Ok(crc) }
}

/// The data of a gzip member and the checks behind it.
pub fn decode_gzip(input: &mut Input, output: &mut Output) -> Result<(u32, u64), Fault> {
	inflate(input, output)?;
	let sums = output.finish_member()?;
	let (crc, length) = (u32::from_le_bytes(input.bytes()?), u32::from_le_bytes(input.bytes()?));
	compare(sums, crc, length)?;
	Ok(sums)
}

/// How to read the entry a zip file starts with.
pub struct ZipEntry {
	stored: bool,
	/// Checksum and length, unless they follow the data.
	sums: Option<(u32, u32)>,
}

pub fn read_zip_header(input: &mut Input) -> Result<ZipEntry, Fault> {
	let header: [u8; 30] = input.bytes()?;
	let short = |at: usize| u16::from_le_bytes([header[at], header[at + 1]]);
	let long = |at: usize| u32::from(short(at)) | u32::from(short(at + 2)) << 16;
	let (flags, method) = (short(6), short(8));
	if flags & 1 != 0 {
		return Err(Fault::Unsupported(" is encrypted -- not supported".into()));
	}
	let sums_follow = flags & 8 != 0;
	// Data that is only stored has no end of its own.
	if !matches!(method, 0 | 8) || method == 0 && sums_follow {
		return Err(Fault::Unsupported(": first entry not deflated or stored -- use unzip".into()));
	}
	for _ in 0..u32::from(short(26)) + u32::from(short(28)) {
		input.byte()?;
	}
	Ok(ZipEntry { stored: method == 0, sums: (!sums_follow).then(|| (long(14), long(22))) })
}

pub fn decode_zip(entry: ZipEntry, input: &mut Input, output: &mut Output) -> Result<(u32, u64), Fault> {
	if entry.stored {
		let mut left = entry.sums.map_or(0, |(_, length)| length as usize);
		while left > 0 {
			let data = input.available()?;
			let count = data.len().min(left);
			if count == 0 {
				return Err(Fault::Truncated);
			}
			output.write(&data[..count])?;
			input.skip(count);
			left -= count;
		}
	} else {
		inflate(input, output)?;
	}
	let sums = output.finish_member()?;
	let (crc, length) = match entry.sums {
		Some(sums) => sums,
		None => {
			if input.peek(4)? == ZIP_DESCRIPTOR_MAGIC {
				input.skip(4);
			}
			let crc = u32::from_le_bytes(input.bytes()?);
			let _compressed: [u8; 4] = input.bytes()?;
			(crc, u32::from_le_bytes(input.bytes()?))
		},
	};
	compare(sums, crc, length)?;
	Ok(sums)
}
