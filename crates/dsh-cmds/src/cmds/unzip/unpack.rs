//! The data of a member: decrypted and decompressed by the crate `zip`.

use std::io::{self, Read};

use ::zip::{
	read::{ZipReadOptions, read_zipfile_from_stream_with_options},
	result::ZipError,
};

use super::{
	archive::{Cursor, ENCRYPTED, Header, STREAMED, UTF8},
	bytes::u16_at,
	fields::{self, AES, ZIP64},
};

pub const STORED: u16 = 0;
pub const SHRUNK: u16 = 1;
pub const IMPLODED: u16 = 6;
pub const DEFLATED: u16 = 8;
pub const DEFLATED_64: u16 = 9;
pub const BZIPPED: u16 = 12;
/// Not a method: the real one is in the field for it.
pub const ENCRYPTED_AES: u16 = 99;

/// What has to be known to unpack a member that starts at the cursor.
pub struct Packed<'a> {
	pub header: &'a Header,
	/// Its method, also if it is encrypted with AES.
	pub method: u16,
	aes: Option<&'a [u8]>,
}

#[derive(Debug)]
pub enum Refusal {
	WrongPassword,
	/// What is there cannot be the start of such data.
	Broken,
}

/// The method behind AES, if that is what the field is about.
pub fn method_of(method: u16, extra: &[u8]) -> u16 {
	let aes = fields::find(extra, AES).filter(|field| method == ENCRYPTED_AES && field.len() == 7);
	aes.map_or(method, |field| u16_at(field, 5))
}

impl<'a> Packed<'a> {
	pub fn new(header: &'a Header) -> Self {
		let aes = fields::find(&header.extra, AES).filter(|_| header.method == ENCRYPTED_AES);
		Self { header, method: method_of(header.method, &header.extra), aes }
	}

	/// Whether there is a checksum. The newer kind of AES has its own.
	pub fn has_checksum(&self) -> bool {
		self.aes.is_none_or(|field| u16_at(field, 0) != 2)
	}

	/// Whether the password is right, as far as its first bytes tell. For the old
	/// encryption, one wrong password in 256 passes.
	pub fn opens_with(&self, cursor: &mut Cursor, password: &[u8]) -> io::Result<bool> {
		const LONGEST_HEAD: u64 = 18;
		let start = cursor.at();
		let result = self.read_some(cursor, LONGEST_HEAD.min(self.header.packed), Some(password), |_| ());
		cursor.go_to(start)?;
		match result {
			Ok(()) => Ok(true),
			Err(Refusal::WrongPassword) => Ok(false),
			Err(Refusal::Broken) => Err(io::ErrorKind::InvalidData.into()),
		}
	}

	/// Hands what is inside to `take`. The cursor is behind the data then.
	pub fn read<T>(&self, cursor: &mut Cursor, password: Option<&[u8]>, take: impl FnOnce(&mut dyn Read) -> T) -> Result<T, Refusal> {
		self.read_some(cursor, self.header.packed, password, take)
	}

	fn read_some<T>(
		&self,
		cursor: &mut Cursor,
		length: u64,
		password: Option<&[u8]>,
		take: impl FnOnce(&mut dyn Read) -> T,
	) -> Result<T, Refusal> {
		let head = self.head();
		let mut source = head.as_slice().chain(cursor.take(length));
		// Only the old methods need the size. For the others it may well be wrong, as for
		// files over 4 GB from programs that know nothing of such.
		let size = if matches!(self.method, SHRUNK | IMPLODED) { self.header.size } else { u64::MAX };
		let options = ZipReadOptions::default()
			.password(password)
			.ignore_crc32(true)
			.override_compressed_size(self.header.packed)
			.override_uncompressed_size(size);
		match read_zipfile_from_stream_with_options(&mut source, options) {
			Ok(Some(mut file)) => Ok(take(&mut file)),
			Err(ZipError::InvalidPassword) => Err(Refusal::WrongPassword),
			Ok(None) | Err(_) => Err(Refusal::Broken),
		}
	}

	/// A header with nothing in it but what is needed to unpack. That in the archive may
	/// have faults that are of no importance here, and which the crate does not accept.
	fn head(&self) -> Vec<u8> {
		let header = self.header;
		let flags = header.flags & !UTF8 & if self.aes.is_some() { !STREAMED } else { !0 };
		// A day that exists; the time is what the old encryption compares.
		let time = 1 << 21 | 1 << 16 | (header.time.bits() & 0xffff);
		let mut extra = [ZIP64.to_le_bytes(), 16u16.to_le_bytes()].concat();
		extra.extend_from_slice(&header.size.to_le_bytes());
		extra.extend_from_slice(&header.packed.to_le_bytes());
		if let Some(field) = self.aes {
			extra.extend_from_slice(&AES.to_le_bytes());
			extra.extend_from_slice(&u16::try_from(field.len()).unwrap_or(0).to_le_bytes());
			extra.extend_from_slice(field);
		}
		let mut head = b"PK\x03\x04".to_vec();
		head.extend_from_slice(&45u16.to_le_bytes());
		head.extend_from_slice(&flags.to_le_bytes());
		head.extend_from_slice(&header.method.to_le_bytes());
		for number in [time, header.crc, u32::MAX, u32::MAX] {
			head.extend_from_slice(&number.to_le_bytes());
		}
		head.extend_from_slice(&0u16.to_le_bytes());
		head.extend_from_slice(&u16::try_from(extra.len()).unwrap_or(0).to_le_bytes());
		head.extend_from_slice(&extra);
		head
	}

	pub fn is_encrypted(&self) -> bool {
		self.header.flags & ENCRYPTED != 0
	}
}
