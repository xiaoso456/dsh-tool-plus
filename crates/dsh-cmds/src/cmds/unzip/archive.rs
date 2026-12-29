//! The structure of an archive: the records at its end, its directory, and the header
//! in front of every member.
//!
//! The crate `zip` has a reader for it, which gives every name just once and refuses
//! archives with small faults. unzip lists them as they are and unpacks what it can.

use std::{
	fs::File,
	io::{self, BufReader, Read, Seek, SeekFrom},
	rc::Rc,
};

use super::{
	bytes::{u16_at, u32_at, u64_at},
	fields::{self, Incomplete, Large, Stamps, ZIP64},
};
use crate::moment::DosTime;

const LOCAL: &[u8] = b"PK\x03\x04";
pub const CENTRAL: &[u8; 4] = b"PK\x01\x02";
const END: &[u8] = b"PK\x05\x06";
const END_64: &[u8] = b"PK\x06\x06";
const LOCATOR: &[u8] = b"PK\x06\x07";

const END_LENGTH: u64 = 22;
const LOCATOR_LENGTH: u64 = 20;
const END_64_LENGTH: u64 = 56;

/// Reads a file from a place of its own, wherever others read it.
pub struct Reader {
	file: Rc<File>,
	at: u64,
}

impl Read for Reader {
	fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
		#[cfg(unix)]
		let count = std::os::unix::fs::FileExt::read_at(&*self.file, buffer, self.at)?;
		#[cfg(windows)]
		let count = std::os::windows::fs::FileExt::seek_read(&*self.file, buffer, self.at)?;
		self.at += count as u64;
		Ok(count)
	}
}

impl Seek for Reader {
	fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
		let place = match to {
			SeekFrom::Start(at) => Some(at),
			SeekFrom::Current(by) => self.at.checked_add_signed(by),
			SeekFrom::End(by) => self.file.metadata()?.len().checked_add_signed(by),
		};
		self.at = place.ok_or(io::ErrorKind::InvalidInput)?;
		Ok(self.at)
	}
}

/// Goes through the archive, mostly forwards.
pub struct Cursor {
	reader: BufReader<Reader>,
	at: u64,
}

impl Cursor {
	fn new(file: &Rc<File>) -> Self {
		Self { reader: BufReader::with_capacity(1 << 16, Reader { file: Rc::clone(file), at: 0 }), at: 0 }
	}

	pub fn at(&self) -> u64 {
		self.at
	}

	pub fn go_to(&mut self, at: u64) -> io::Result<()> {
		let by = i128::from(at) - i128::from(self.at);
		self.reader.seek_relative(i64::try_from(by).map_err(io::Error::other)?)?;
		self.at = at;
		Ok(())
	}

	fn take_array<const N: usize>(&mut self) -> io::Result<[u8; N]> {
		let mut bytes = [0; N];
		self.read_exact(&mut bytes)?;
		Ok(bytes)
	}

	fn take_vec(&mut self, length: u16) -> io::Result<Vec<u8>> {
		let mut bytes = vec![0; length.into()];
		self.read_exact(&mut bytes)?;
		Ok(bytes)
	}
}

impl Read for Cursor {
	fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
		let count = self.reader.read(buffer)?;
		self.at += count as u64;
		Ok(count)
	}
}

/// What the end of the archive says about its directory.
#[derive(Clone, Debug, Default)]
pub struct End {
	pub disk: u32,
	/// The disk that the directory starts on.
	pub first_disk: u32,
	pub entries_here: u64,
	pub entries: u64,
	pub size: u64,
	pub offset: u64,
	pub comment: Vec<u8>,
	/// Which is more than there is if the archive was cut off.
	pub comment_length: u16,
	/// The bytes that this record takes, with the locator of the one for large archives.
	pub span: (u64, u64),
	/// The bytes that the record for large archives takes.
	pub span_64: Option<(u64, u64)>,
	/// Whether something in here did not fit into the normal record.
	pub large: bool,
	/// Where the directory ends.
	pub at: u64,
}

impl End {
	/// Where the directory should end after what the record says.
	pub fn expected(&self) -> u64 {
		self.offset.saturating_add(self.size)
	}
}

/// There should be a record that tells about large archives, but nobody can read it.
pub struct Unreadable;

impl From<io::Error> for Unreadable {
	fn from(_: io::Error) -> Self {
		Self
	}
}

pub struct Archive {
	/// How it was called.
	pub name: String,
	pub length: u64,
	file: Rc<File>,
}

impl Archive {
	pub fn new(name: String, file: File) -> io::Result<Self> {
		Ok(Self { name, length: file.metadata()?.len(), file: Rc::new(file) })
	}

	pub fn cursor(&self) -> Cursor {
		Cursor::new(&self.file)
	}

	/// Looks for the last end record within so many bytes from the end of the file.
	pub fn find_end(&self, within: u64) -> io::Result<Option<End>> {
		const BLOCK: u64 = 1 << 16;
		let first = self.length.saturating_sub(within);
		let mut reader = Reader { file: Rc::clone(&self.file), at: 0 };
		let mut end = self.length;
		let mut block = Vec::new();
		while end >= first + END_LENGTH {
			let start = end.saturating_sub(BLOCK).max(first);
			block.clear();
			reader.at = start;
			(&mut reader).take(end - start).read_to_end(&mut block)?;
			let length = block.len().saturating_sub(END_LENGTH as usize - END.len());
			if let Some(at) = block[..length].windows(END.len()).rposition(|bytes| bytes == END) {
				return self.read_end(start + at as u64).map(Some);
			}
			if start == first {
				break;
			}
			// The record may lie across the border.
			end = start + END_LENGTH - 1;
		}
		Ok(None)
	}

	fn read_end(&self, at: u64) -> io::Result<End> {
		let mut cursor = self.cursor();
		cursor.go_to(at)?;
		let record: [u8; END_LENGTH as usize] = cursor.take_array()?;
		let comment_length = u16_at(&record, 20);
		let mut comment = Vec::new();
		cursor.take(comment_length.into()).read_to_end(&mut comment)?;
		Ok(End {
			disk: u16_at(&record, 4).into(),
			first_disk: u16_at(&record, 6).into(),
			entries_here: u16_at(&record, 8).into(),
			entries: u16_at(&record, 10).into(),
			size: u32_at(&record, 12).into(),
			offset: u32_at(&record, 16).into(),
			comment,
			comment_length,
			span: (at, at + END_LENGTH + u64::from(comment_length)),
			span_64: None,
			large: false,
			at,
		})
	}

	/// Adds what the record for large archives says, if there is one that belongs to
	/// `end`. Tells whether it was in its place.
	pub fn complete(&self, end: &mut End) -> Result<bool, Unreadable> {
		let Some(locator_at) = end.at.checked_sub(LOCATOR_LENGTH) else { return Ok(true) };
		let mut cursor = self.cursor();
		cursor.go_to(locator_at)?;
		let locator: [u8; LOCATOR_LENGTH as usize] = cursor.take_array()?;
		let disks = u32_at(&locator, 16);
		let other_disks = end.disk != 0xffff && disks != 0 && end.disk != disks - 1;
		if !locator.starts_with(LOCATOR) || other_disks {
			return Ok(true);
		}
		let mut at = u64_at(&locator, 8);
		let last = locator_at.checked_sub(END_64_LENGTH).filter(|_| at <= locator_at).ok_or(Unreadable)?;
		let mut read = |at: u64| -> Result<[u8; END_64_LENGTH as usize], Unreadable> {
			cursor.go_to(at)?;
			Ok(cursor.take_array()?)
		};
		let mut record = read(at)?;
		let in_place = record.starts_with(END_64);
		if !in_place {
			// Something may have been put in front of the archive.
			at = last;
			record = read(at)?;
			if !record.starts_with(END_64) {
				return Err(Unreadable);
			}
		}

		let [disk, first_disk] = [16, 20].map(|at| u32_at(&record, at));
		let [entries_here, entries, size, offset] = [24, 32, 40, 48].map(|at| u64_at(&record, at));
		const SHORT: u64 = u16::MAX as u64;
		const LONG: u64 = u32::MAX as u64;
		let fields = [
			(u64::from(end.first_disk), u64::from(first_disk), SHORT),
			(end.entries_here, entries_here, SHORT),
			(end.entries, entries, SHORT),
			(end.size, size, LONG),
			(end.offset, offset, LONG),
		];
		let agrees = |(short, long, ones): &(u64, u64, u64)| short == ones || short == long;
		if disk != u32_at(&locator, 4) || !fields.iter().all(agrees) {
			return Ok(in_place);
		}
		let needed = |(short, long, ones): &(u64, u64, u64)| short == ones && long != ones;
		end.large = fields.iter().any(needed) || (end.disk == 0xffff && disk != 0xffff);
		if end.disk == 0xffff {
			end.disk = disk;
		}
		(end.first_disk, end.entries_here, end.entries, end.size, end.offset) = (first_disk, entries_here, entries, size, offset);
		end.span.0 = locator_at;
		end.span_64 = Some((at, at.saturating_add(12).saturating_add(u64_at(&record, 4))));
		end.at = at;
		Ok(in_place)
	}
}

/// The system that an entry was made on, which decides what the header means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Host(pub u8);

impl Host {
	pub const FAT: Self = Self(0);
	pub const AMIGA: Self = Self(1);
	pub const VMS: Self = Self(2);
	pub const UNIX: Self = Self(3);
	pub const VM_CMS: Self = Self(4);
	pub const ATARI: Self = Self(5);
	pub const HPFS: Self = Self(6);
	pub const CPM: Self = Self(9);
	pub const TOPS20: Self = Self(10);
	pub const NTFS: Self = Self(11);
	pub const QDOS: Self = Self(12);
	pub const ACORN: Self = Self(13);
	pub const MVS: Self = Self(15);
	pub const BEOS: Self = Self(16);
	pub const TANDEM: Self = Self(17);
	pub const THEOS: Self = Self(18);
	pub const ATHEOS: Self = Self(30);
}

/// What the directory says about an entry.
#[derive(Clone, Debug)]
pub struct Entry {
	pub version: u8,
	pub host: Host,
	pub needed_version: u8,
	pub needed_host: Host,
	pub flags: u16,
	pub method: u16,
	pub time: DosTime,
	pub crc: u32,
	pub packed: u64,
	pub size: u64,
	pub disk: u32,
	pub internal: u16,
	pub external: u32,
	/// Of the header in front of its data, as it is written there.
	pub offset: u64,
	pub raw_name: Vec<u8>,
	pub extra: Vec<u8>,
	pub comment: Vec<u8>,
	/// The numbers for large files are missing.
	pub incomplete: bool,
}

/// Its data is encrypted.
pub const ENCRYPTED: u16 = 1;
/// What the old encryption puts in front of the data.
pub const ENCRYPTION_HEAD: u64 = 12;
/// The sizes and the checksum are not in the header but behind the data.
pub const STREAMED: u16 = 1 << 3;
pub const UTF8: u16 = 1 << 11;

/// What comes next in the directory.
pub enum Next {
	Entry(Box<Entry>),
	/// Something else, and whether it is what comes behind a directory.
	Other { end: bool },
}

impl Entry {
	pub fn is_encrypted(&self) -> bool {
		self.flags & ENCRYPTED != 0
	}

	/// How long its data is packed, without what encryption puts in front.
	pub fn packed_data(&self) -> u64 {
		if self.is_encrypted() { self.packed.saturating_sub(ENCRYPTION_HEAD) } else { self.packed }
	}

	/// When the file was changed, if a field knows it better than the entry itself.
	pub fn modified(&self) -> Option<i64> {
		Stamps::read(&self.extra, true, self.time).modified
	}

	pub fn read_next(cursor: &mut Cursor) -> io::Result<Next> {
		let signature: [u8; 4] = cursor.take_array()?;
		if signature != *CENTRAL {
			return Ok(Next::Other { end: signature == END || signature == END_64 });
		}
		let head: [u8; 42] = cursor.take_array()?;
		let raw_name = cursor.take_vec(u16_at(&head, 24))?;
		let extra = cursor.take_vec(u16_at(&head, 26))?;
		let comment = cursor.take_vec(u16_at(&head, 28))?;
		let mut entry = Self {
			version: head[0],
			host: Host(head[1]),
			needed_version: head[2],
			needed_host: Host(head[3]),
			flags: u16_at(&head, 4),
			method: u16_at(&head, 6),
			time: DosTime::from_bits(u32_at(&head, 8)),
			crc: u32_at(&head, 12),
			packed: u32_at(&head, 16).into(),
			size: u32_at(&head, 20).into(),
			disk: u16_at(&head, 30).into(),
			internal: u16_at(&head, 32),
			external: u32_at(&head, 34),
			offset: u32_at(&head, 38).into(),
			raw_name,
			extra,
			comment,
			incomplete: false,
		};
		// PKWARE keeps a checksum in the other bytes then.
		if entry.internal & 4 != 0 {
			entry.external &= 0xff;
		}
		let large = Large { size: &mut entry.size, packed: &mut entry.packed, offset: Some(&mut entry.offset), disk: Some(&mut entry.disk) };
		entry.incomplete = matches!(large.fill(&entry.extra), Err(Incomplete));
		Ok(Next::Entry(Box::new(entry)))
	}
}

/// The header in front of the data of a member.
#[derive(Clone, Debug)]
pub struct Header {
	pub flags: u16,
	pub method: u16,
	pub time: DosTime,
	pub crc: u32,
	pub packed: u64,
	pub size: u64,
	pub raw_name: Vec<u8>,
	pub extra: Vec<u8>,
	pub incomplete: bool,
}

impl Header {
	/// Nothing if there is no header here. Leaves the cursor at the data.
	pub fn read(cursor: &mut Cursor) -> io::Result<Option<Self>> {
		if cursor.take_array::<4>()? != LOCAL {
			return Ok(None);
		}
		let head: [u8; 26] = cursor.take_array()?;
		let raw_name = cursor.take_vec(u16_at(&head, 22))?;
		let extra = cursor.take_vec(u16_at(&head, 24))?;
		let mut header = Self {
			flags: u16_at(&head, 2),
			method: u16_at(&head, 4),
			time: DosTime::from_bits(u32_at(&head, 6)),
			crc: u32_at(&head, 10),
			packed: u32_at(&head, 14).into(),
			size: u32_at(&head, 18).into(),
			raw_name,
			extra,
			incomplete: false,
		};
		let large = Large { size: &mut header.size, packed: &mut header.packed, offset: None, disk: None };
		header.incomplete = matches!(large.fill(&header.extra), Err(Incomplete));
		Ok(Some(header))
	}
}

/// Goes over the sizes and the checksum behind the data of a member, with or without
/// a signature in front.
pub fn skip_descriptor(cursor: &mut Cursor, header: &Header) -> io::Result<()> {
	const SIGNATURE: u32 = 0x0807_4b50;
	let start = cursor.at();
	let numbers: [u8; 12] = cursor.take_array()?;
	let [first, second, third] = [0, 4, 8].map(|at| u32_at(&numbers, at));
	// Any of the numbers may look like the signature by chance.
	let same = |value: u64| value & 0xffff_ffff == SIGNATURE.into();
	let signed = first == SIGNATURE
		&& (header.crc != SIGNATURE
			|| (second == SIGNATURE && (!same(header.packed) || (third == SIGNATURE && !same(header.size)))));
	let large = fields::find(&header.extra, ZIP64).is_some();
	let length = if signed { 16 } else { 12 } + if large { 8 } else { 0 };
	cursor.go_to(start + length - 1)?;
	// The last one has to be there.
	cursor.take_array::<1>().map(drop)
}
