//! Applies the formats to the input, block by block.

use super::{
	color::{RESET, Shown, choose},
	format::{Conversion, Field, Piece, Program, Unit},
};

/// How much is read at a time.
const ROOM: usize = 1 << 16;

/// How much input makes a table for two bytes worth its time: twice as many numbers
/// as it has.
const MUCH: usize = 1 << 18;

type Tables = Vec<Vec<Vec<Option<Table>>>>;

pub struct Display<'a> {
	program: &'a Program,
	/// For each unit of each format: what its pieces make of the few bytes they show.
	tables: Tables,
	/// The most bytes that a piece with a table shows.
	tabled: usize,
	/// How much input there was so far.
	seen: usize,
	all: bool,
	/// Whole blocks and the beginning of the next.
	buffer: Vec<u8>,
	held: usize,
	/// The offset of the buffer.
	address: u64,
	/// The last block that was shown.
	previous: Vec<u8>,
	repeats: bool,
	out: Vec<u8>,
}

impl<'a> Display<'a> {
	/// With `all`, blocks like the one before are shown too.
	pub fn new(program: &'a Program, all: bool) -> Result<Self, String> {
		let size = program.block.checked_mul((ROOM / program.block.max(1)).max(1)).unwrap_or(program.block);
		let mut buffer = Vec::new();
		buffer.try_reserve_exact(size).map_err(|_| format!("cannot allocate {size} bytes: Cannot allocate memory"))?;
		buffer.resize(size, 0);
		Ok(Self {
			program,
			tables: tables(program, 1),
			tabled: 1,
			seen: 0,
			all,
			buffer,
			held: 0,
			address: 0,
			previous: Vec::new(),
			repeats: false,
			out: Vec::new(),
		})
	}

	/// Where more input goes. It is empty if the formats show no input.
	pub fn room(&mut self) -> &mut [u8] {
		&mut self.buffer[self.held..]
	}

	/// What to print after `read` bytes were put into the room. The input starts at
	/// the offset `start`.
	pub fn take(&mut self, read: usize, start: u64) -> &[u8] {
		self.out.clear();
		self.address = self.address.max(start);
		self.held += read;
		self.seen += read;
		if self.tabled < 2 && self.seen >= MUCH {
			self.tabled = 2;
			self.tables = tables(self.program, 2);
		}
		let size = self.program.block;
		let whole = self.held - self.held % size;
		for at in (0..whole).step_by(size) {
			let block = &self.buffer[at..at + size];
			if !self.all && self.previous == block {
				if !self.repeats {
					self.out.extend_from_slice(b"*\n");
				}
				self.repeats = true;
			} else {
				self.repeats = false;
				self.previous.clear();
				self.previous.extend_from_slice(block);
				Page { block, address: self.address, end: None }.show(self.program, &self.tables, &mut self.out);
			}
			self.address += size as u64;
		}
		self.buffer.copy_within(whole..self.held, 0);
		self.held -= whole;
		&self.out
	}

	/// What to print at the end: a block that is not full, and what is shown once.
	pub fn finish(&mut self, start: u64) -> &[u8] {
		self.out.clear();
		self.address = self.address.max(start);
		if self.held > 0 {
			let block = &mut self.buffer[..self.program.block];
			block[self.held..].fill(0);
			let page = Page { block, address: self.address, end: Some(self.held) };
			page.show(self.program, &self.tables, &mut self.out);
			self.address += self.held as u64;
		}
		if self.address > 0 {
			for piece in &self.program.end {
				let end = Page { block: &[], address: self.address, end: None };
				match &piece.field {
					None => self.out.extend_from_slice(&piece.text),
					Some(field) if matches!(field.conversion, Conversion::Address(_)) => {
						end.piece(&piece.text, field, 0, &mut self.out);
					},
					Some(_) => {},
				}
			}
		}
		&self.out
	}
}

fn tables(program: &Program, most: usize) -> Tables {
	let of_unit = |unit: &Unit| unit.pieces.iter().map(|piece| Table::new(piece, most)).collect();
	program.formats.iter().map(|format| format.iter().map(of_unit).collect()).collect()
}

/// A block and where it is in the input.
struct Page<'a> {
	block: &'a [u8],
	address: u64,
	/// Where the input ends, if it does so within the block. Zeros follow.
	end: Option<usize>,
}

impl Page<'_> {
	fn show(&self, program: &Program, tables: &Tables, out: &mut Vec<u8>) {
		for (format, tables) in program.formats.iter().zip(tables) {
			let mut at = 0;
			for (unit, tables) in format.iter().zip(tables) {
				for left in (0..unit.times).rev() {
					at = self.unit(unit, tables, at, left == 0, out);
				}
			}
		}
	}

	fn unit(&self, unit: &Unit, tables: &[Option<Table>], mut at: usize, last: bool, out: &mut Vec<u8>) -> usize {
		for (piece, table) in unit.pieces.iter().zip(tables) {
			let Some(field) = &piece.field else {
				let kept = piece.text.len() - usize::from(last && unit.trims);
				out.extend_from_slice(&piece.text[..kept]);
				continue;
			};
			match table {
				Some(table) if !self.ends_before(at) => out.extend_from_slice(table.get(&self.block[at..])),
				_ => self.piece(&piece.text, field, at, out),
			}
			at += field.bytes;
		}
		at
	}

	fn ends_before(&self, at: usize) -> bool {
		self.end.is_some_and(|end| at >= end)
	}

	/// Shows a conversion and the text before it.
	fn piece(&self, text: &[u8], field: &Field, at: usize, out: &mut Vec<u8>) {
		let address = self.address + at as u64;
		let ended = self.ends_before(at);
		let shown = match field.conversion {
			Conversion::Address(_) if !ended => Shown::Address,
			_ => Shown::Data(&self.block[at..at + field.bytes]),
		};
		let color = choose(&field.colors, address, field.bytes, &shown);
		out.extend_from_slice(color.unwrap_or_default());
		out.extend_from_slice(text);
		if ended {
			field.layout.blank(out);
		} else {
			convert(field, &self.block[at..], address, out);
		}
		if color.is_some() {
			out.extend_from_slice(RESET);
		}
	}
}

/// All that a piece can become which shows one or two bytes.
struct Table {
	bytes: usize,
	text: Vec<u8>,
	ends: Vec<usize>,
}

impl Table {
	/// `None` if the piece shows more than `most` bytes, or not only depends on them.
	fn new(piece: &Piece, most: usize) -> Option<Self> {
		let fits = |field: &&Field| (1..=most).contains(&field.bytes) && field.colors.is_empty();
		let field = piece.field.as_ref().filter(fits)?;
		if field.conversion == Conversion::Text {
			return None;
		}
		let mut table = Self { bytes: field.bytes, text: Vec::new(), ends: vec![0] };
		for index in 0..1_u32 << (8 * field.bytes) {
			table.text.extend_from_slice(&piece.text);
			convert(field, &index.to_le_bytes()[..field.bytes], 0, &mut table.text);
			table.ends.push(table.text.len());
		}
		Some(table)
	}

	/// What is made of the bytes at the beginning of `data`.
	fn get(&self, data: &[u8]) -> &[u8] {
		let index = match *data {
			[first, second, ..] if self.bytes == 2 => u16::from_le_bytes([first, second]).into(),
			_ => usize::from(data[0]),
		};
		&self.text[self.ends[index]..self.ends[index + 1]]
	}
}

const NAMES: [&str; 32] = [
	"nul", "soh", "stx", "etx", "eot", "enq", "ack", "bel", "bs", "ht", "lf", "vt", "ff", "cr", "so", "si", "dle", "dc1",
	"dc2", "dc3", "dc4", "nak", "syn", "etb", "can", "em", "sub", "esc", "fs", "gs", "rs", "us",
];

/// Shows the bytes at the beginning of `data`.
fn convert(field: &Field, data: &[u8], address: u64, out: &mut Vec<u8>) {
	let layout = &field.layout;
	let printable = |byte| matches!(byte, b' '..=b'~');
	match field.conversion {
		Conversion::Address(b'd') => layout.signed(address.cast_signed(), out),
		Conversion::Address(notation) => layout.unsigned(notation, address, out),
		Conversion::Character => layout.character(data[0], out),
		Conversion::Printable => layout.character(if printable(data[0]) { data[0] } else { b'.' }, out),
		Conversion::Escaped => match data[0] {
			b'\0' => layout.text(b"\\0", out),
			0x07 => layout.text(b"\\a", out),
			0x08 => layout.text(b"\\b", out),
			0x0c => layout.text(b"\\f", out),
			b'\n' => layout.text(b"\\n", out),
			b'\r' => layout.text(b"\\r", out),
			b'\t' => layout.text(b"\\t", out),
			0x0b => layout.text(b"\\v", out),
			byte if printable(byte) => layout.character(byte, out),
			byte => layout.text(format!("{byte:03o}").as_bytes(), out),
		},
		Conversion::Named => match data[0] {
			0x7f => layout.text(b"del", out),
			byte if printable(byte) => layout.character(byte, out),
			byte => match NAMES.get(usize::from(byte)) {
				Some(name) => layout.text(name.as_bytes(), out),
				None => layout.unsigned(b'x', byte.into(), out),
			},
		},
		// Without a precision it goes on to the end of the block.
		Conversion::Text => layout.text(data.split(|&byte| byte == 0).next().unwrap_or_default(), out),
		Conversion::Signed => {
			let unused = 64 - 8 * field.bytes as u32;
			layout.signed((number(&data[..field.bytes]) << unused).cast_signed() >> unused, out);
		},
		Conversion::Unsigned(letter) => layout.unsigned(letter, number(&data[..field.bytes]), out),
		Conversion::Float(letter) => {
			let value = match data {
				[a, b, c, d, ..] if field.bytes == 4 => f32::from_ne_bytes([*a, *b, *c, *d]).into(),
				_ => f64::from_bits(number(&data[..field.bytes])),
			};
			layout.float(letter, value, out);
		},
	}
}

/// 1, 2, 4 or 8 bytes in the order of this computer.
fn number(bytes: &[u8]) -> u64 {
	match *bytes {
		[a] => a.into(),
		[a, b] => u16::from_ne_bytes([a, b]).into(),
		[a, b, c, d] => u32::from_ne_bytes([a, b, c, d]).into(),
		[a, b, c, d, e, f, g, h] => u64::from_ne_bytes([a, b, c, d, e, f, g, h]),
		_ => 0,
	}
}
