//! Numbers and characters laid out as by `printf()` in C.

use std::io::Write;

/// What stands between `%` and the letter.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Layout {
	left: bool,
	plus: bool,
	space: bool,
	alternative: bool,
	zeros: bool,
	width: usize,
	precision: Option<usize>,
}

/// Digits after the point that a `f64` can have. The rest are zeros.
const MOST_DECIMALS: usize = 1100;

/// Digits of an integer, in octal.
const MOST_DIGITS: usize = 22;

impl Layout {
	/// `None` if C would not take it.
	pub fn parse(text: &[u8]) -> Option<Self> {
		let mut layout = Self::default();
		let mut rest = text;
		while let [flag, after @ ..] = rest {
			match flag {
				b'-' => layout.left = true,
				b'+' => layout.plus = true,
				b' ' => layout.space = true,
				b'#' => layout.alternative = true,
				b'0' => layout.zeros = true,
				_ => break,
			}
			rest = after;
		}
		let mut parts = std::str::from_utf8(rest).ok()?.splitn(2, '.');
		let number = |digits: &str| match digits {
			"" => Some(0),
			digits if digits.bytes().all(|digit| digit.is_ascii_digit()) => {
				digits.parse::<i32>().ok().map(|number| number as usize)
			},
			_ => None,
		};
		layout.width = number(parts.next()?)?;
		layout.precision = match parts.next() {
			Some(digits) => Some(number(digits)?),
			None => None,
		};
		Some(layout)
	}

	/// As many spaces as an empty text takes.
	pub fn blank(&self, out: &mut Vec<u8>) {
		out.resize(out.len() + self.width, b' ');
	}

	pub fn text(&self, text: &[u8], out: &mut Vec<u8>) {
		let text = &text[..self.precision.unwrap_or(text.len()).min(text.len())];
		self.pad(text.len(), out, |out| out.extend_from_slice(text));
	}

	pub fn character(&self, character: u8, out: &mut Vec<u8>) {
		self.pad(1, out, |out| out.push(character));
	}

	pub fn signed(&self, value: i64, out: &mut Vec<u8>) {
		self.number(self.sign(value < 0), b"", value.unsigned_abs(), 10, b'a', out);
	}

	/// `letter` is one of `ouxX`.
	pub fn unsigned(&self, letter: u8, value: u64, out: &mut Vec<u8>) {
		let marked = self.alternative && value != 0;
		match letter {
			b'o' => self.number(b"", b"", value, 8, b'a', out),
			b'x' => self.number(b"", if marked { b"0x" } else { b"" }, value, 16, b'a', out),
			b'X' => self.number(b"", if marked { b"0X" } else { b"" }, value, 16, b'A', out),
			_ => self.number(b"", b"", value, 10, b'a', out),
		}
	}

	/// `letter` is one of `efgEG`.
	pub fn float(&self, letter: u8, value: f64, out: &mut Vec<u8>) {
		let sign = self.sign(value.is_sign_negative());
		let value = value.abs();
		let mut body = Vec::new();
		if value.is_finite() {
			let precision = self.precision.unwrap_or(6);
			match letter.to_ascii_lowercase() {
				b'f' => fixed(value, precision, self.alternative, &mut body),
				b'e' => scientific(value, precision, self.alternative, &mut body),
				_ => self.shortest(value, precision.max(1), &mut body),
			}
		} else {
			body.extend_from_slice(if value.is_nan() { b"nan" } else { b"inf" });
		}
		if letter.is_ascii_uppercase() {
			body.make_ascii_uppercase();
		}
		if self.zeros && !self.left && value.is_finite() {
			out.extend_from_slice(sign);
			let zeros = self.width.saturating_sub(sign.len() + body.len());
			out.resize(out.len() + zeros, b'0');
			out.extend_from_slice(&body);
		} else {
			self.pad(sign.len() + body.len(), out, |out| {
				out.extend_from_slice(sign);
				out.extend_from_slice(&body);
			});
		}
	}

	/// `%g`: the exponent decides which way it is written.
	fn shortest(&self, value: f64, digits: usize, out: &mut Vec<u8>) {
		scientific(value, digits - 1, self.alternative, out);
		let mut end = out.iter().rposition(|&byte| byte == b'e').unwrap_or(out.len());
		let exponent = std::str::from_utf8(&out[end + 1..]).ok().and_then(|text| text.parse::<i64>().ok()).unwrap_or(0);
		// The digits after the point if it is written without an exponent.
		if exponent >= -4
			&& let Ok(decimals) = usize::try_from(digits as i64 - 1 - exponent)
		{
			out.clear();
			fixed(value, decimals, self.alternative, out);
			end = out.len();
		}
		if !self.alternative && out[..end].contains(&b'.') {
			let zeros = out[..end].iter().rev().take_while(|&&byte| byte == b'0').count();
			let point = usize::from(out[end - zeros - 1] == b'.');
			out.drain(end - zeros - point..end);
		}
	}

	fn sign(&self, negative: bool) -> &'static [u8] {
		match (negative, self.plus, self.space) {
			(true, ..) => b"-",
			(_, true, _) => b"+",
			(_, _, true) => b" ",
			_ => b"",
		}
	}

	fn number(&self, sign: &[u8], mark: &[u8], value: u64, base: u64, ten: u8, out: &mut Vec<u8>) {
		let mut digits = [b'0'; MOST_DIGITS];
		// Constants spare the divisions, which take most of the time.
		let start = match base {
			8 => write_digits::<8>(value, ten, &mut digits),
			16 => write_digits::<16>(value, ten, &mut digits),
			_ => write_digits::<10>(value, ten, &mut digits),
		};
		let mut least = self.precision.unwrap_or(1);
		if base == 8 && self.alternative {
			least = least.max(MOST_DIGITS - start + 1);
		}
		let taken = sign.len() + mark.len();
		if self.zeros && !self.left && self.precision.is_none() {
			least = least.max(self.width.saturating_sub(taken));
		}
		// There are zeros in front of the digits already, mostly enough.
		let digits = &digits[start.min(MOST_DIGITS.saturating_sub(least))..];
		let zeros = least.saturating_sub(digits.len());
		self.pad(taken + zeros + digits.len(), out, |out| {
			out.extend_from_slice(sign);
			out.extend_from_slice(mark);
			if zeros > 0 {
				out.resize(out.len() + zeros, b'0');
			}
			out.extend_from_slice(digits);
		});
	}

	fn pad(&self, length: usize, out: &mut Vec<u8>, write: impl FnOnce(&mut Vec<u8>)) {
		let spaces = self.width.saturating_sub(length);
		if !self.left {
			out.resize(out.len() + spaces, b' ');
		}
		write(out);
		if self.left {
			out.resize(out.len() + spaces, b' ');
		}
	}
}

/// Writes the digits to the end of the buffer, and tells where they start. 0 has none.
fn write_digits<const BASE: u64>(mut value: u64, ten: u8, digits: &mut [u8; MOST_DIGITS]) -> usize {
	let mut start = digits.len();
	while value > 0 {
		start -= 1;
		let digit = (value % BASE) as u8;
		digits[start] = if digit < 10 { b'0' + digit } else { ten + digit - 10 };
		value /= BASE;
	}
	start
}

fn fixed(value: f64, precision: usize, point: bool, out: &mut Vec<u8>) {
	let exact = precision.min(MOST_DECIMALS);
	let _ = write!(out, "{value:.exact$}");
	out.resize(out.len() + precision - exact, b'0');
	if precision == 0 && point {
		out.push(b'.');
	}
}

fn scientific(value: f64, precision: usize, point: bool, out: &mut Vec<u8>) {
	let exact = precision.min(MOST_DECIMALS);
	let text = format!("{value:.exact$e}");
	let (digits, exponent) = text.split_once('e').unwrap_or((&text, "0"));
	out.extend_from_slice(digits.as_bytes());
	out.resize(out.len() + precision - exact, b'0');
	if precision == 0 && point {
		out.push(b'.');
	}
	let (sign, exponent) = exponent.strip_prefix('-').map_or(('+', exponent), |exponent| ('-', exponent));
	let _ = write!(out, "e{sign}{exponent:0>2}");
}
