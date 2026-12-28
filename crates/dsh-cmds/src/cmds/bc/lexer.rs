//! Splits the program into tokens. A further line is taken only when the
//! statement at hand needs one.

use super::input::Source;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keyword {
	Auto,
	Break,
	Continue,
	Define,
	Else,
	For,
	Halt,
	History,
	Ibase,
	If,
	Last,
	Length,
	Limits,
	Obase,
	Print,
	Quit,
	Random,
	Read,
	Return,
	Scale,
	Sqrt,
	Void,
	Warranty,
	While,
}

const KEYWORDS: [(&str, Keyword); 24] = [
	("auto", Keyword::Auto),
	("break", Keyword::Break),
	("continue", Keyword::Continue),
	("define", Keyword::Define),
	("else", Keyword::Else),
	("for", Keyword::For),
	("halt", Keyword::Halt),
	("history", Keyword::History),
	("ibase", Keyword::Ibase),
	("if", Keyword::If),
	("last", Keyword::Last),
	("length", Keyword::Length),
	("limits", Keyword::Limits),
	("obase", Keyword::Obase),
	("print", Keyword::Print),
	("quit", Keyword::Quit),
	("random", Keyword::Random),
	("read", Keyword::Read),
	("return", Keyword::Return),
	("scale", Keyword::Scale),
	("sqrt", Keyword::Sqrt),
	("void", Keyword::Void),
	("warranty", Keyword::Warranty),
	("while", Keyword::While),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Token {
	Name(String),
	Number(Vec<u8>),
	Text(Vec<u8>),
	Keyword(Keyword),
	/// An operator, a bracket or a separator.
	Sign(&'static str),
	Newline,
	/// A comment that goes on to the end of the program.
	OpenComment,
	End,
}

/// The first that fits is taken, so longer ones come first.
const SIGNS: [&str; 33] = [
	"==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "%=", "^=", "=", "<", ">", "!", "+", "-",
	"*", "/", "%", "^", "(", ")", "{", "}", "[", "]", ";", ",", "&",
];

pub struct Lexer {
	source: Source,
	/// What was read of the program and where the next token starts in it.
	text: Vec<u8>,
	at: usize,
	line: usize,
	/// Bytes that cannot be part of a program, not yet complained about.
	illegal: Vec<(usize, u8)>,
}

fn is_name_part(byte: u8) -> bool {
	byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_'
}

fn is_digit(byte: u8) -> bool {
	byte.is_ascii_digit() || byte.is_ascii_uppercase()
}

impl Lexer {
	pub fn new(source: Source) -> Self {
		Self { source, text: Vec::new(), at: 0, line: 1, illegal: Vec::new() }
	}

	pub fn line(&self) -> usize {
		self.line
	}

	/// Each with the line it was on.
	pub fn take_illegal(&mut self) -> Vec<(usize, u8)> {
		std::mem::take(&mut self.illegal)
	}

	/// Whether the next token may have to be waited for.
	pub fn may_wait(&self) -> bool {
		self.at == self.text.len() && self.source.may_wait()
	}

	/// Where the line at hand ends; more of them may have been read already.
	fn line_end(&self) -> usize {
		let rest = &self.text[self.at..];
		self.at + rest.iter().position(|byte| *byte == b'\n').unwrap_or(rest.len())
	}

	pub fn next(&mut self) -> Token {
		loop {
			let Some(byte) = self.peek_line() else { return Token::End };
			if byte == b'"'
				&& let Some(length) = self.find_closing(1, b"\"")
			{
				let text = self.text[self.at + 1..][..length].to_vec();
				self.advance(length + 2);
				return Token::Text(text);
			}
			let rest = &self.text[self.at..];
			match byte {
				b'\n' => {
					self.at += 1;
					self.line += 1;
					return Token::Newline;
				},
				b' ' | b'\t' | b'\r' => self.at += 1,
				b'#' => self.at = self.line_end(),
				_ if rest.starts_with(b"/*") => {
					let Some(length) = self.find_closing(2, b"*/") else {
						self.at = self.text.len();
						return Token::OpenComment;
					};
					self.advance(length + 4);
				},
				b'\\' if let Some(length) = continuation(rest) => {
					self.advance(length);
				},
				b'a'..=b'z' => return self.read_word(),
				b'.' if !rest.get(1).is_some_and(|next| is_digit(*next)) => {
					self.at += 1;
					return Token::Keyword(Keyword::Last);
				},
				b'.' => return self.read_number(),
				_ if is_digit(byte) => return self.read_number(),
				_ => {
					if let Some(sign) = SIGNS.into_iter().find(|sign| rest.starts_with(sign.as_bytes())) {
						self.at += sign.len();
						return Token::Sign(sign);
					}
					self.illegal.push((self.line, byte));
					self.at += 1;
				},
			}
		}
	}

	/// The next byte, from a new line if this one is used up.
	fn peek_line(&mut self) -> Option<u8> {
		if self.at == self.text.len() {
			self.text.clear();
			self.at = 0;
			self.extend();
		}
		self.text.get(self.at).copied()
	}

	/// Unreadable input counts as its end.
	fn extend(&mut self) -> bool {
		self.source.read_line(&mut self.text).unwrap_or(false)
	}

	/// How much there is between the `skip` bytes that open something and what closes it.
	fn find_closing(&mut self, skip: usize, closing: &[u8]) -> Option<usize> {
		let start = self.at + skip;
		let mut from = start;
		loop {
			if let Some(found) = self.text[from..].windows(closing.len()).position(|part| part == closing) {
				return Some(from + found - start);
			}
			// The closing part does not go over the end of a line.
			from = self.text.len();
			if !self.extend() {
				return None;
			}
		}
	}

	fn advance(&mut self, count: usize) {
		let passed = &self.text[self.at..self.at + count];
		self.line += passed.iter().filter(|byte| **byte == b'\n').count();
		self.at += count;
		self.peek_line();
	}

	fn read_word(&mut self) -> Token {
		let rest = &self.text[self.at..];
		let length = rest.iter().position(|byte| !is_name_part(*byte)).unwrap_or(rest.len());
		let word = String::from_utf8_lossy(&rest[..length]).into_owned();
		self.at += length;
		match KEYWORDS.iter().find(|(name, _)| *name == word) {
			Some((_, keyword)) => Token::Keyword(*keyword),
			None => Token::Name(word),
		}
	}

	/// Digits with at most one point; a backslash at the end of a line continues them.
	fn read_number(&mut self) -> Token {
		let mut digits = Vec::new();
		while let Some(byte) = self.text.get(self.at).copied() {
			if is_digit(byte) || (byte == b'.' && !digits.contains(&b'.')) {
				digits.push(byte);
				self.at += 1;
			} else if let Some(length) = continuation(&self.text[self.at..]) {
				self.advance(length);
			} else {
				break;
			}
		}
		Token::Number(digits)
	}
}

/// The length of a backslash with the end of the line after it.
fn continuation(text: &[u8]) -> Option<usize> {
	[&b"\\\n"[..], b"\\\r\n"].into_iter().find(|mark| text.starts_with(mark)).map(<[u8]>::len)
}
