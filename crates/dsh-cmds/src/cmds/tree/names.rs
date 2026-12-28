//! How names are written on a terminal.

use std::env;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Unprintable {
	/// By their numbers.
	Escaped,
	/// `-q`: as question marks.
	Hidden,
	/// `-N`: as they are.
	Raw,
}

#[derive(Clone, Copy)]
pub struct Names {
	pub unprintable: Unprintable,
	/// `-Q`: in double quotes.
	pub quoted: bool,
	/// Whether the terminal takes UTF-8 or nothing but ASCII.
	pub utf8: bool,
}

impl Names {
	pub fn write(self, name: &[u8], out: &mut Vec<u8>) {
		if self.quoted {
			out.push(b'"');
		}
		match (self.unprintable, self.utf8) {
			(Unprintable::Raw, _) => out.extend_from_slice(name),
			(_, true) => self.write_utf8(name, out),
			(_, false) => name.iter().for_each(|byte| self.write_ascii(*byte, out)),
		}
		if self.quoted {
			out.push(b'"');
		}
	}

	fn write_utf8(self, name: &[u8], out: &mut Vec<u8>) {
		for chunk in name.utf8_chunks() {
			let mut rest = chunk.valid();
			while let Some(at) = rest.find(is_unprintable) {
				let letter = rest[at..].chars().next().unwrap_or_default();
				out.extend_from_slice(&rest.as_bytes()[..at]);
				self.write_unprintable(letter.into(), out);
				rest = &rest[at + letter.len_utf8()..];
			}
			out.extend_from_slice(rest.as_bytes());
			for byte in chunk.invalid() {
				self.write_unprintable((*byte).into(), out);
			}
		}
	}

	/// With the escapes of C, so that a shell can read the name back.
	fn write_ascii(self, byte: u8, out: &mut Vec<u8>) {
		let escape = match byte {
			0x07 => b'a',
			0x08 => b'b',
			b'\t' => b't',
			b'\n' => b'n',
			0x0b => b'v',
			0x0c => b'f',
			b'\r' => b'r',
			b'\\' => b'\\',
			b' ' if !self.quoted => b' ',
			b'"' if self.quoted => b'"',
			b' '..=b'~' => return out.push(byte),
			_ => return self.write_unprintable(byte.into(), out),
		};
		out.extend([b'\\', escape]);
	}

	fn write_unprintable(self, number: u32, out: &mut Vec<u8>) {
		if self.unprintable == Unprintable::Hidden {
			out.push(b'?');
		} else {
			out.extend(format!("\\{number:03o}").bytes());
		}
	}
}

fn is_unprintable(letter: char) -> bool {
	letter.is_control() || matches!(letter, '\u{2028}' | '\u{2029}')
}

/// Whether the locale is one with UTF-8. Windows has none to go by.
pub fn locale_is_utf8() -> bool {
	let locale = ["LC_ALL", "LC_CTYPE", "LANG"].iter().find_map(|name| env::var(name).ok().filter(|value| !value.is_empty()));
	match locale {
		Some(locale) => {
			let locale = locale.to_ascii_lowercase();
			locale.contains("utf-8") || locale.contains("utf8")
		},
		None => cfg!(windows),
	}
}
