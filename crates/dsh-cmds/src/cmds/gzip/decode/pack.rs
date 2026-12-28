//! What `pack` wrote (`.z`): one Huffman code for the whole file.

use super::{Fault, bits::Bits, stream::{Input, Output}};

const LONGEST: usize = 25;

/// Within a length the codes of inner nodes come first, then those of characters.
struct Level {
	inner: usize,
	characters: std::ops::Range<usize>,
}

pub fn decode(input: &mut Input, output: &mut Output) -> Result<u64, Fault> {
	let length = u32::from_be_bytes(input.bytes()?);
	let depth = usize::from(input.byte()?);
	if !(1..=LONGEST).contains(&depth) {
		return Err(Fault::Format);
	}
	let mut counts = Vec::with_capacity(depth);
	for _ in 0..depth {
		counts.push(usize::from(input.byte()?));
	}
	// Two of the longest codes are not counted. One of them is the end mark, which
	// is not in the list of characters either.
	counts[depth - 1] += 2;
	let characters_and_end: usize = counts.iter().sum();
	if characters_and_end > 257 {
		return Err(Fault::Format);
	}
	let mut characters = Vec::with_capacity(characters_and_end);
	for _ in 1..characters_and_end {
		characters.push(input.byte()?);
	}

	let mut levels = Vec::with_capacity(depth);
	let (mut nodes, mut end) = (0, characters_and_end);
	for count in counts.iter().rev() {
		let inner = nodes / 2;
		levels.push(Level { inner, characters: end - count..end });
		nodes = inner + count;
		end -= count;
	}
	if nodes != 2 {
		return Err(Fault::Format);
	}
	levels.reverse();

	let mut bits = Bits::new(input);
	'text: loop {
		let mut code = 0;
		for level in &levels {
			code = code << 1 | bits.bit()? as usize;
			let Some(index) = code.checked_sub(level.inner) else { continue };
			let at = level.characters.start + index;
			if !level.characters.contains(&at) {
				return Err(Fault::Format);
			}
			match characters.get(at) {
				Some(character) => output.push(*character)?,
				None => break 'text,
			}
			continue 'text;
		}
		return Err(Fault::Format);
	}
	let (_, written) = output.finish_member()?;
	if written == u64::from(length) { Ok(written) } else { Err(Fault::Sums { crc: false, length: true }) }
}
