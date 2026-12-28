//! Where the program and the answers for `read()` come from.

use std::{
	cell::RefCell,
	io::{self, BufRead, BufReader, Read},
	rc::Rc,
};

/// Standard input, which may hold both, so it is taken no further than needed.
#[derive(Clone)]
pub struct Stdin(Rc<RefCell<BufReader<Box<dyn Read>>>>);

impl Stdin {
	pub fn new(input: Box<dyn Read>) -> Self {
		Self(Rc::new(RefCell::new(BufReader::with_capacity(1 << 16, input))))
	}

	/// Whether taking the next line may have to wait for it.
	pub fn may_wait(&self) -> bool {
		!self.0.borrow().buffer().contains(&b'\n')
	}

	/// The number that comes next: what follows it stays, a line without one is dropped.
	pub fn read_number(&self) -> io::Result<Answer> {
		let mut input = self.0.borrow_mut();
		let mut sign = None;
		let mut digits = Vec::new();
		while let Some(byte) = input.fill_buf()?.first().copied() {
			let started = sign.is_some() || !digits.is_empty();
			match byte {
				_ if byte.is_ascii_whitespace() && !started => {},
				b'+' | b'-' if !started => sign = Some(byte),
				b'.' if !digits.contains(&b'.') => digits.push(byte),
				_ if byte.is_ascii_alphanumeric() => digits.push(byte.to_ascii_uppercase()),
				b'\\' => {
					input.consume(1);
					if input.fill_buf()?.first() == Some(&b'\r') {
						input.consume(1);
					}
				},
				_ => break,
			}
			input.consume(1);
		}
		if digits.is_empty() {
			input.skip_until(b'\n')?;
		}
		Ok(Answer { negative: sign == Some(b'-'), digits })
	}
}

/// A number as it was typed, in capitals.
pub struct Answer {
	pub negative: bool,
	pub digits: Vec<u8>,
}

/// Where a program is read from.
pub enum Source {
	File(io::Cursor<Vec<u8>>),
	Stdin(Stdin),
}

impl Source {
	/// Add the next line to `line`; `false` at the end.
	pub fn read_line(&mut self, line: &mut Vec<u8>) -> io::Result<bool> {
		let count = match self {
			Self::File(text) => text.read_until(b'\n', line)?,
			Self::Stdin(input) => input.0.borrow_mut().read_until(b'\n', line)?,
		};
		if count > 0 && !line.ends_with(b"\n") {
			line.push(b'\n');
		}
		Ok(count > 0)
	}

	pub fn may_wait(&self) -> bool {
		matches!(self, Self::Stdin(input) if input.may_wait())
	}
}
