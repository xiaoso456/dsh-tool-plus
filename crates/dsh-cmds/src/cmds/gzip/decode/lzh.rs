//! What `compress -H` of SCO wrote: matches within 8 KiB, the codes in blocks
//! with their own tables, as in the archiver `ar` of Haruhiko Okumura.

use super::{Fault, bits::Bits, stream::{Input, Output}};

const WINDOW: usize = 1 << 13;
const SHORTEST_MATCH: usize = 3;
const LONGEST_MATCH: usize = 256;
const LONGEST_CODE: usize = 16;
/// Characters and match lengths share one alphabet.
const SYMBOLS: usize = 256 + LONGEST_MATCH + 1 - SHORTEST_MATCH;
const DISTANCES: usize = 14;
const LENGTHS: usize = LONGEST_CODE + 3;

enum Code {
	/// Only one symbol, which takes no bits.
	Always(usize),
	Table { counts: [usize; LONGEST_CODE + 1], symbols: Vec<usize> },
}

impl Code {
	fn from_lengths(lengths: &[usize]) -> Result<Self, Fault> {
		let mut counts = [0; LONGEST_CODE + 1];
		for length in lengths {
			*counts.get_mut(*length).ok_or(Fault::Format)? += 1;
		}
		counts[0] = 0;
		let space: usize = (1..=LONGEST_CODE).map(|length| counts[length] << (LONGEST_CODE - length)).sum();
		if space != 1 << LONGEST_CODE {
			return Err(Fault::Format);
		}
		let mut symbols: Vec<usize> = (0..lengths.len()).filter(|symbol| lengths[*symbol] > 0).collect();
		symbols.sort_by_key(|symbol| lengths[*symbol]);
		Ok(Self::Table { counts, symbols })
	}

	fn read(&self, bits: &mut Bits) -> Result<usize, Fault> {
		let (counts, symbols) = match self {
			Self::Always(symbol) => return Ok(*symbol),
			Self::Table { counts, symbols } => (counts, symbols),
		};
		let (mut code, mut first, mut index) = (0, 0, 0);
		for count in &counts[1..] {
			code = code << 1 | bits.bit()? as usize;
			if code < first + count {
				return Ok(symbols[index + code - first]);
			}
			index += count;
			first = (first + count) << 1;
		}
		Err(Fault::Format)
	}
}

/// A short table: three bits a length, longer ones counted on in ones. After
/// `gap_after` lengths, two bits say how many zeros to put in.
fn read_short_table(bits: &mut Bits, size: usize, count_bits: u32, gap_after: Option<usize>) -> Result<Code, Fault> {
	let count = bits.take(count_bits)? as usize;
	if count == 0 {
		let only = bits.take(count_bits)? as usize;
		return if only < size { Ok(Code::Always(only)) } else { Err(Fault::Format) };
	}
	let mut lengths = Vec::with_capacity(size);
	while lengths.len() < count {
		let mut length = bits.take(3)? as usize;
		if length == 7 {
			while bits.bit()? == 1 {
				length += 1;
			}
		}
		lengths.push(length);
		if Some(lengths.len()) == gap_after {
			lengths.resize(lengths.len() + bits.take(2)? as usize, 0);
		}
	}
	if lengths.len() > size { Err(Fault::Format) } else { Code::from_lengths(&lengths) }
}

fn read_symbol_table(bits: &mut Bits) -> Result<Code, Fault> {
	let lengths_code = read_short_table(bits, LENGTHS, 5, Some(3))?;
	let count = bits.take(9)? as usize;
	if count == 0 {
		let only = bits.take(9)? as usize;
		return if only < SYMBOLS { Ok(Code::Always(only)) } else { Err(Fault::Format) };
	}
	let mut lengths = Vec::with_capacity(SYMBOLS);
	while lengths.len() < count {
		let zeros = match lengths_code.read(bits)? {
			0 => 1,
			1 => bits.take(4)? as usize + 3,
			2 => bits.take(9)? as usize + 20,
			length => {
				lengths.push(length - 2);
				continue;
			},
		};
		lengths.resize(lengths.len() + zeros, 0);
	}
	if lengths.len() > SYMBOLS { Err(Fault::Format) } else { Code::from_lengths(&lengths) }
}

/// The last bytes written, that matches refer to.
struct Window {
	bytes: [u8; WINDOW],
	at: usize,
}

impl Window {
	fn behind(&self, distance: usize) -> u8 {
		self.bytes[(self.at + WINDOW - 1 - distance) % WINDOW]
	}

	fn push(&mut self, byte: u8, output: &mut Output) -> Result<(), Fault> {
		self.bytes[self.at] = byte;
		self.at = (self.at + 1) % WINDOW;
		output.push(byte)
	}
}

pub fn decode(input: &mut Input, output: &mut Output) -> Result<(), Fault> {
	let mut bits = Bits::new(input);
	let mut window = Window { bytes: [0; WINDOW], at: 0 };
	loop {
		// Nothing at all ends the file as well as an empty block does.
		let block = match bits.take(16) {
			Err(Fault::Truncated) | Ok(0) => return Ok(()),
			other => other?,
		};
		let symbols = read_symbol_table(&mut bits)?;
		let distances = read_short_table(&mut bits, DISTANCES, 4, None)?;
		for _ in 0..block {
			let symbol = symbols.read(&mut bits)?;
			if let Ok(character) = u8::try_from(symbol) {
				window.push(character, output)?;
				continue;
			}
			let distance = match distances.read(&mut bits)? {
				0 => 0,
				width => (1 << (width - 1)) + bits.take(width as u32 - 1)? as usize,
			};
			for _ in 0..symbol - 256 + SHORTEST_MATCH {
				window.push(window.behind(distance), output)?;
			}
		}
	}
}
