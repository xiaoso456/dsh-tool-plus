//! Goes through the directory of an archive, and tells how it came to its end.

use super::{
	archive::{Cursor, End, Entry, Next},
	console::{Code, Console},
	names::{Naming, Traits},
	select::Selection,
};

const DAMAGED: &str = "  (please check that you have transferred or created the zipfile in the\n  appropriate BINARY mode)\n";

/// Hints at the usual reason why an archive makes no sense.
pub fn hint_at_damage(console: &mut Console) {
	console.tell(DAMAGED);
}

/// An entry with what the command line makes of it.
pub struct Listed {
	/// Counted from 1.
	pub number: u64,
	pub entry: Box<Entry>,
	pub name: String,
	pub traits: Traits,
	/// Whether the command line asks for it.
	pub wanted: bool,
}

pub struct Directory<'a> {
	cursor: Cursor,
	end: &'a End,
	naming: &'a Naming,
	selection: Selection,
	count: u64,
	/// What had to be said so far.
	code: Code,
	stray: bool,
}

impl<'a> Directory<'a> {
	/// `cursor` is at the first entry.
	pub fn new(cursor: Cursor, end: &'a End, naming: &'a Naming, selection: Selection) -> Self {
		Self { cursor, end, naming, selection, count: 0, code: Code::Fine, stray: false }
	}

	/// Nothing after the last entry. An error is the reason why there is no telling
	/// what comes next, which was told already.
	pub fn next(&mut self, console: &mut Console) -> Result<Option<Listed>, Code> {
		let entry = match Entry::read_next(&mut self.cursor) {
			Ok(Next::Entry(entry)) => entry,
			Ok(Next::Other { end }) => return self.finish(end, console),
			Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => {
				console.tell("error:  the central directory is cut off\n");
				return Err(Code::EndOfFile);
			},
			Err(_) => {
				console.tell("error:  zipfile read error\n");
				return Err(Code::Damaged);
			},
		};
		self.count += 1;
		if entry.incomplete {
			console.tell("warning:  extra field (type: 0x0001) corrupt.  Continuing...\n");
			self.code = Code::Warning;
		}
		let traits = self.naming.traits(&entry);
		let name = self.naming.of_entry(&entry, traits, console);
		let wanted = self.selection.takes(&name);
		Ok(Some(Listed { number: self.count, entry, name, traits, wanted }))
	}

	fn finish(&mut self, end: bool, console: &mut Console) -> Result<Option<Listed>, Code> {
		// Without the record for large archives, the number of entries is cut to 16 bits.
		let mask = if self.end.span_64.is_some() { u64::MAX } else { u16::MAX.into() };
		if self.count & mask != self.end.entries {
			let number = self.count + 1;
			console.tell(format!("error:  expected central file header signature not found (file #{number}).\n"));
			hint_at_damage(console);
			return Err(Code::Damaged);
		}
		self.stray = !end && !self.end.large;
		Ok(None)
	}

	pub fn selection(&self) -> &Selection {
		&self.selection
	}

	/// Whether something follows that does not belong there.
	pub fn stray(&self) -> bool {
		self.stray
	}

	/// To be called after the last entry. Tells what is odd about the end.
	pub fn conclude(&self, console: &mut Console) -> Code {
		if !self.stray {
			return self.code;
		}
		console.tell("\nnote:  didn't find end-of-central-dir signature at end of central dir.\n");
		Code::Warning
	}
}
