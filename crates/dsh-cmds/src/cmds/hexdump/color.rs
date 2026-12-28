//! Colors in formats: `_L[red:0x41@16-31,!blue:abc@0]` after a conversion.

use super::options::ColorMode;
use crate::host::Host;

pub const RESET: &[u8] = b"\x1b[0m";

fn sequence(name: &[u8]) -> Option<&'static [u8]> {
	Some(match name {
		b"black" => b"\x1b[30m",
		b"blink" => b"\x1b[5m",
		b"blue" => b"\x1b[34m",
		b"bold" => b"\x1b[1m",
		b"brown" => b"\x1b[33m",
		b"cyan" => b"\x1b[36m",
		b"darkgray" => b"\x1b[1;30m",
		b"gray" | b"lightgray" => b"\x1b[37m",
		b"green" => b"\x1b[32m",
		b"halfbright" => b"\x1b[2m",
		b"lightblue" => b"\x1b[1;34m",
		b"lightcyan" => b"\x1b[1;36m",
		b"lightgreen" => b"\x1b[1;32m",
		b"lightmagenta" => b"\x1b[1;35m",
		b"lightred" => b"\x1b[1;31m",
		b"magenta" => b"\x1b[35m",
		b"red" => b"\x1b[31m",
		b"reset" => RESET,
		b"reverse" => b"\x1b[7m",
		b"white" => b"\x1b[1;37m",
		b"yellow" => b"\x1b[1;33m",
		_ => return None,
	})
}

impl ColorMode {
	pub fn wanted(self, host: &Host) -> bool {
		// A console of Windows needs no TERM to show colors.
		let capable = || host.var("TERM").map_or(cfg!(windows), |name| !matches!(name, "" | "dumb"));
		match self {
			Self::Always => true,
			Self::Never => false,
			Self::Auto => host.stdout.is_terminal() && capable(),
			Self::Unsaid => host.stdout.is_terminal() && host.var("NO_COLOR").is_none() && capable(),
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Wanted {
	Anything,
	Value(i64),
	Text(Vec<u8>),
}

/// The offsets a rule is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Span {
	first: i64,
	length: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rule {
	sequence: &'static [u8],
	unless: bool,
	wanted: Wanted,
	span: Option<Span>,
}

/// What a rule looks at.
pub enum Shown<'a> {
	Address,
	Data(&'a [u8]),
}

/// Why rules cannot be used.
pub enum Wrong {
	Format,
	Length,
}

/// Rules for a conversion of `bytes` bytes. There are none if a color is unknown.
pub fn parse(text: &[u8], bytes: usize) -> Result<Vec<Rule>, Wrong> {
	let mut rules = Vec::new();
	let mut rest = text;
	while !rest.is_empty() {
		let unless = take(&mut rest, b'!');
		let end = rest.iter().position(|byte| b":@,".contains(byte)).unwrap_or(rest.len());
		let Some(sequence) = sequence(&rest[..end]) else { return Ok(Vec::new()) };
		rest = &rest[end..];
		let wanted = if take(&mut rest, b':') { wanted(&mut rest)? } else { Wanted::Anything };
		let span = if take(&mut rest, b'@') { Some(span(&mut rest, bytes)?) } else { None };
		if let Wanted::Text(text) = &wanted {
			// It has to fit the last piece of a long span.
			let last = span.and_then(|span| span.length.checked_sub(1)).map_or(bytes, |before| before % bytes + 1);
			if text.len() != last {
				return Err(Wrong::Length);
			}
		}
		rules.push(Rule { sequence, unless, wanted, span });
		if !take(&mut rest, b',') && !rest.is_empty() {
			return Ok(Vec::new());
		}
	}
	Ok(rules)
}

fn take(rest: &mut &[u8], expected: u8) -> bool {
	let there = rest.first() == Some(&expected);
	if there {
		*rest = &rest[1..];
	}
	there
}

fn number(rest: &mut &[u8], base: u32) -> Result<i64, Wrong> {
	let end = rest.iter().position(|&byte| !char::from(byte).is_digit(base)).unwrap_or(rest.len());
	let (digits, after) = rest.split_at(end);
	*rest = after;
	if digits.is_empty() {
		return Ok(0);
	}
	std::str::from_utf8(digits).ok().and_then(|digits| i64::from_str_radix(digits, base).ok()).ok_or(Wrong::Format)
}

fn wanted(rest: &mut &[u8]) -> Result<Wanted, Wrong> {
	if let [b'0', b'x' | b'X', digits @ ..] = *rest {
		*rest = digits;
		return number(rest, 16).map(Wanted::Value);
	}
	if rest.first() == Some(&b'0') {
		return number(rest, 8).map(Wanted::Value);
	}
	let end = rest.iter().position(|&byte| byte == b',').unwrap_or(rest.len());
	// An @ at the end is no offset but what is looked for.
	let end = match rest[..end].iter().rposition(|&byte| byte == b'@') {
		Some(at) if at + 1 < end => at,
		_ => end,
	};
	let (text, after) = rest.split_at(end);
	*rest = after;
	Ok(Wanted::Text(text.to_vec()))
}

fn span(rest: &mut &[u8], bytes: usize) -> Result<Span, Wrong> {
	let first = number(rest, 10)?;
	if !take(rest, b'-') {
		return Ok(Span { first, length: bytes });
	}
	let last = number(rest, 10)?;
	// Nothing of an address is at an offset.
	if last < first || bytes == 0 {
		return Err(Wrong::Length);
	}
	Ok(Span { first, length: (last - first) as usize + 1 })
}

impl Rule {
	/// The place in what is at `address` that the rule is about, and its length.
	fn place(&self, address: i64, bytes: usize) -> Option<(usize, usize)> {
		let Some(span) = self.span else { return Some((0, bytes)) };
		if bytes == 0 {
			return (span.first == address).then_some((0, 0));
		}
		// A long span is looked at in pieces, each of which has to lie within one conversion.
		let passed = usize::try_from(address - span.first).unwrap_or(0).div_ceil(bytes) * bytes;
		let length = span.length.checked_sub(passed).filter(|&length| length > 0)?.min(bytes);
		let offset = usize::try_from(span.first - address + passed as i64).ok()?;
		(offset.checked_add(length)? <= bytes).then_some((offset, length))
	}

	fn applies(&self, address: i64, bytes: usize, shown: &Shown) -> bool {
		let Some((offset, length)) = self.place(address, bytes) else { return false };
		let found = match (&self.wanted, shown) {
			(Wanted::Anything, _) => return true,
			(Wanted::Value(value), Shown::Address) => *value == address,
			(Wanted::Text(_), Shown::Address) => false,
			(Wanted::Value(value), Shown::Data(data)) => {
				length <= 8 && {
					let mut there = [0; 8];
					there[..length].copy_from_slice(&data[offset..offset + length]);
					*value == i64::from_ne_bytes(there)
				}
			},
			(Wanted::Text(text), Shown::Data(data)) => data[offset..offset + length] == text[..],
		};
		found != self.unless
	}
}

/// The first color whose rule applies.
pub fn choose(rules: &[Rule], address: u64, bytes: usize, shown: &Shown) -> Option<&'static [u8]> {
	let address = i64::try_from(address).unwrap_or(i64::MAX);
	rules.iter().find(|rule| rule.applies(address, bytes, shown)).map(|rule| rule.sequence)
}
