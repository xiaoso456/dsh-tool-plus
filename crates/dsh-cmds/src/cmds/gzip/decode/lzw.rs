//! What `compress` wrote (`.Z`): LZW with codes of 9 to 16 bits, lowest bit first.

use super::{Fault, stream::{Input, Output}};

const FIRST_BITS: usize = 9;
const MOST_BITS: usize = 16;
const CLEAR: usize = 256;

/// Codes come in groups of eight of one width. When the width changes, the rest
/// of the group is filler.
struct Codes<'a, 'b> {
	input: &'a mut Input<'b>,
	width: usize,
	group: [u8; MOST_BITS + 1],
	bits: usize,
	at: usize,
}

impl Codes<'_, '_> {
	fn set_width(&mut self, width: usize) {
		self.width = width;
		(self.bits, self.at) = (0, 0);
	}

	fn next(&mut self) -> Result<Option<usize>, Fault> {
		if self.at + self.width > self.bits {
			let bytes = self.input.peek(self.width)?;
			let count = bytes.len();
			self.group[..count].copy_from_slice(bytes);
			self.input.skip(count);
			(self.bits, self.at) = (count * 8, 0);
			if self.width > self.bits {
				return Ok(None);
			}
		}
		let code = (0..self.width).fold(0, |code, offset| {
			let bit = self.at + offset;
			code | usize::from(self.group[bit / 8] >> (bit % 8) & 1) << offset
		});
		self.at += self.width;
		Ok(Some(code))
	}
}

pub fn decode(input: &mut Input, output: &mut Output) -> Result<(), Fault> {
	let flags = input.byte()?;
	let most_bits = usize::from(flags & 0x1f);
	let clears = flags & 0x80 != 0;
	if most_bits > MOST_BITS {
		return Err(Fault::Unsupported(format!(": compressed with {most_bits} bits, can only handle {MOST_BITS} bits")));
	}
	if most_bits < FIRST_BITS {
		return Err(Fault::Format);
	}
	let limit = 1 << most_bits;
	let first_free = if clears { CLEAR + 1 } else { CLEAR };
	let mut prefix = vec![0_u16; limit];
	let mut suffix = vec![0_u8; limit];
	let mut free = first_free;
	// The text of a code comes out backwards.
	let mut text = Vec::new();
	let mut previous: Option<(usize, u8)> = None;
	let mut codes = Codes { input, width: FIRST_BITS, group: [0; MOST_BITS + 1], bits: 0, at: 0 };

	loop {
		if free >= 1 << codes.width && codes.width < most_bits {
			codes.set_width(codes.width + 1);
		}
		let Some(code) = codes.next()? else { break };
		if clears && code == CLEAR {
			free = first_free;
			previous = None;
			codes.set_width(FIRST_BITS);
			continue;
		}
		let Some((before, first)) = previous else {
			let literal = u8::try_from(code).map_err(|_| Fault::Format)?;
			output.push(literal)?;
			previous = Some((code, literal));
			continue;
		};
		let mut rest = code;
		// The code being defined right now: the previous text and its first byte again.
		if code >= free {
			if code > free || free == limit {
				return Err(Fault::Format);
			}
			text.push(first);
			rest = before;
		}
		while rest >= CLEAR {
			text.push(suffix[rest]);
			rest = usize::from(prefix[rest]);
		}
		let start = rest as u8;
		output.push(start)?;
		while let Some(byte) = text.pop() {
			output.push(byte)?;
		}
		if free < limit {
			prefix[free] = before as u16;
			suffix[free] = start;
			free += 1;
		}
		previous = Some((code, start));
	}
	Ok(())
}
