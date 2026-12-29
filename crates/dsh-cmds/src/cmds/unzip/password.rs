//! Finds the password for encrypted members.

use std::io::{self, IsTerminal};

use super::{archive::Cursor, console::shown, unpack::Packed};

pub enum Key {
	Right(Vec<u8>),
	Wrong,
	/// There is nobody to ask.
	Unknown,
	/// There is not even enough data for a password check.
	Broken,
}

pub struct Passwords {
	given: Option<String>,
	/// The one that was used last.
	current: Option<Vec<u8>>,
	/// Whether the user can be asked, and still wants to be.
	ask: bool,
	/// Nothing in this archive was encrypted yet.
	fresh: bool,
}

impl Passwords {
	pub fn new(given: Option<String>) -> Self {
		Self { given, current: None, ask: true, fresh: true }
	}

	/// Every archive may have another password.
	pub fn next_archive(&mut self) {
		self.fresh = true;
	}

	/// Finds the one for the member at the cursor, which stays there.
	pub fn find(&mut self, packed: &Packed, cursor: &mut Cursor, archive: &str, name: &str) -> Key {
		if std::mem::take(&mut self.fresh) {
			self.current = self.given.clone().map(String::into_bytes);
			self.ask &= self.given.is_none();
		}
		if let Some(key) = &self.current {
			match packed.opens_with(cursor, key) {
				Ok(true) => return Key::Right(key.clone()),
				Err(_) => return Key::Broken,
				Ok(false) if !self.ask => return Key::Wrong,
				Ok(false) => {},
			}
		}
		if !self.ask {
			return Key::Wrong;
		}
		let first = format!("[{}] {} password: ", shown(archive), shown(name));
		for prompt in [first.as_str(), "password incorrect--reenter: ", "password incorrect--reenter: "] {
			let Ok(answer) = ask(prompt) else { return Key::Unknown };
			// Nothing means that there is no password to come.
			self.ask = !answer.is_empty();
			let key = answer.into_bytes();
			match packed.opens_with(cursor, &key) {
				Ok(true) => {
					self.current = Some(key.clone());
					return Key::Right(key);
				},
				Err(_) => return Key::Broken,
				Ok(false) if !self.ask => break,
				Ok(false) => {},
			}
		}
		Key::Wrong
	}
}

fn ask(prompt: &str) -> io::Result<String> {
	if !io::stderr().is_terminal() {
		return Err(io::ErrorKind::Unsupported.into());
	}
	rpassword::prompt_password(prompt)
}
