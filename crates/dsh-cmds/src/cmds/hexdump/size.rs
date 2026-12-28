//! Sizes as `-n` and `-s` take them: `16`, `0x10`, `020`, `1K`, `1KB`, `1.5MiB`.

#[derive(Debug, PartialEq, Eq)]
pub enum Unusable {
	Invalid,
	TooLarge,
}

const UNITS: &str = "KMGTPEZY";

/// The number at the beginning of the text in the notation of C, and what follows it.
fn number(text: &str) -> Result<(u64, &str), Unusable> {
	let hexadecimal = text
		.strip_prefix("0x")
		.or_else(|| text.strip_prefix("0X"))
		.filter(|rest| rest.starts_with(|digit: char| digit.is_ascii_hexdigit()));
	let (base, digits) = match hexadecimal {
		Some(rest) => (16, rest),
		None if text.starts_with('0') => (8, text),
		None => (10, text),
	};
	let end = digits.find(|digit: char| !digit.is_digit(base)).unwrap_or(digits.len());
	let (digits, rest) = digits.split_at(end);
	if digits.is_empty() {
		return Err(Unusable::Invalid);
	}
	// What cannot be converted now only has too many digits.
	Ok((u64::from_str_radix(digits, base).map_err(|_| Unusable::TooLarge)?, rest))
}

pub fn parse(text: &str) -> Result<u64, Unusable> {
	let text = text.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '\x0b');
	let (whole, rest) = number(text.strip_prefix('+').unwrap_or(text))?;
	if rest.is_empty() {
		return Ok(whole);
	}
	let (fraction, unit) = match rest.strip_prefix('.') {
		Some(rest) => rest.split_at(rest.find(|digit: char| !digit.is_ascii_digit()).unwrap_or(rest.len())),
		None => ("", rest),
	};
	let mut letters = unit.chars();
	let letter = letters.next().ok_or(Unusable::Invalid)?;
	let power = UNITS.find(letter.to_ascii_uppercase()).ok_or(Unusable::Invalid)?;
	let step: u64 = match letters.as_str() {
		"" | "iB" | "ib" => 1024,
		"B" | "b" => 1000,
		_ => return Err(Unusable::Invalid),
	};
	let unit = step.checked_pow(power as u32 + 1);
	let whole = match (whole, unit) {
		(0, _) => 0,
		(_, None) => return Err(Unusable::TooLarge),
		(_, Some(unit)) => whole.checked_mul(unit).ok_or(Unusable::TooLarge)?,
	};
	Ok(whole.saturating_add(part_of(fraction, unit.unwrap_or(u64::MAX))))
}

/// Each digit counts for itself and is rounded, as on Linux: 1.15K are 1177 bytes.
fn part_of(fraction: &str, unit: u64) -> u64 {
	let mut divisor: u64 = 1;
	let mut sum = 0;
	for digit in fraction.bytes().map(|digit| u64::from(digit - b'0')) {
		let Some(next) = divisor.checked_mul(10) else { break };
		divisor = next;
		if let Some(share) = divisor.checked_div(digit) {
			sum += unit / share;
		}
	}
	sum
}

#[cfg(test)]
mod tests {
	use super::{Unusable, parse};

	#[test]
	fn sizes_are_read_as_on_linux() {
		for (text, expected) in [
			("10", 10),
			(" +10", 10),
			("0x10", 16),
			("010", 8),
			("0", 0),
			("1K", 1024),
			("1k", 1024),
			("1Kb", 1000),
			("0x1K", 1024),
			("2MiB", 2 << 20),
			("1.5K", 1536),
			("1.05K", 1024 + 51),
			("1.15K", 1024 + 102 + 51),
			("1.K", 1024),
			("0Y", 0),
		] {
			assert_eq!(parse(text), Ok(expected), "{text}");
		}
		for text in ["", "x", "-1", "1.5", "08", "1B", "1KiBx", "1K5", "0x"] {
			assert_eq!(parse(text), Err(Unusable::Invalid), "{text}");
		}
		for text in ["99999999999999999999", "16E", "1Y"] {
			assert_eq!(parse(text), Err(Unusable::TooLarge), "{text}");
		}
	}
}
