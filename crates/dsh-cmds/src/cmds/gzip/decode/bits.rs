//! Bits taken from the highest of each byte down, as `pack` and `compress -H` wrote them.

use super::{Fault, stream::Input};

pub struct Bits<'a, 'b> {
	input: &'a mut Input<'b>,
	held: u32,
	count: u32,
}

impl<'a, 'b> Bits<'a, 'b> {
	pub fn new(input: &'a mut Input<'b>) -> Self {
		Self { input, held: 0, count: 0 }
	}

	pub fn bit(&mut self) -> Result<u32, Fault> {
		if self.count == 0 {
			self.held = u32::from(self.input.byte()?);
			self.count = 8;
		}
		self.count -= 1;
		Ok(self.held >> self.count & 1)
	}

	pub fn take(&mut self, count: u32) -> Result<u32, Fault> {
		(0..count).try_fold(0, |value, _| Ok(value << 1 | self.bit()?))
	}
}
