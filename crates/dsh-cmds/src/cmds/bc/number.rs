//! Decimal numbers of any size: an integer and how many of its digits are
//! behind the point. Results are cut, never rounded.
//!
//! Most scripts stay within 38 digits, so those are plain machine integers;
//! larger ones are shared, which makes reading a variable cheap at any size.

use std::{cell::RefCell, cmp::Ordering, collections::HashMap, rc::Rc};

use num_bigint::{BigInt, BigUint, Sign};
use num_integer::Integer;
use num_traits::{One, Signed, ToPrimitive, Zero};

#[derive(Clone, Debug)]
enum Digits {
	Small(i128),
	Big(Rc<BigInt>),
}

#[derive(Clone, Debug)]
pub struct Num {
	digits: Digits,
	scale: u32,
}

/// The powers of ten a machine integer can hold.
const SMALL_POWERS: [i128; 39] = {
	let mut powers = [1; 39];
	let mut at = 1;
	while at < 39 {
		powers[at] = powers[at - 1] * 10;
		at += 1;
	}
	powers
};

/// How many large powers of ten to keep: a script uses few different scales.
const KEPT_POWERS: usize = 64;

pub fn power_of_ten(exponent: u32) -> Rc<BigInt> {
	thread_local!(static KEPT: RefCell<HashMap<u32, Rc<BigInt>>> = RefCell::default());
	KEPT.with_borrow_mut(|kept| {
		if let Some(power) = kept.get(&exponent) {
			return Rc::clone(power);
		}
		if kept.len() >= KEPT_POWERS {
			kept.clear();
		}
		let power = Rc::new(BigInt::from(10).pow(exponent));
		kept.insert(exponent, Rc::clone(&power));
		power
	})
}

fn small_power(exponent: u32) -> Option<i128> {
	SMALL_POWERS.get(exponent as usize).copied()
}

/// Bits a number may take before `^` gives up instead of filling the memory.
const MAX_POWER_BITS: u64 = 1 << 33;

impl From<i64> for Num {
	fn from(value: i64) -> Self {
		Self::small(i128::from(value), 0)
	}
}

impl From<bool> for Num {
	fn from(value: bool) -> Self {
		Self::small(i128::from(value), 0)
	}
}

impl Num {
	pub const ZERO: Self = Self::small(0, 0);
	pub const ONE: Self = Self::small(1, 0);

	const fn small(digits: i128, scale: u32) -> Self {
		Self { digits: Digits::Small(digits), scale }
	}

	pub fn new(digits: BigInt, scale: u32) -> Self {
		match digits.to_i128() {
			Some(small) => Self::small(small, scale),
			None => Self { digits: Digits::Big(Rc::new(digits)), scale },
		}
	}

	pub fn scale(&self) -> u32 {
		self.scale
	}

	pub fn digits(&self) -> BigInt {
		match &self.digits {
			Digits::Small(digits) => BigInt::from(*digits),
			Digits::Big(digits) => BigInt::clone(digits),
		}
	}

	pub fn is_zero(&self) -> bool {
		matches!(self.digits, Digits::Small(0))
	}

	pub fn is_negative(&self) -> bool {
		match &self.digits {
			Digits::Small(digits) => *digits < 0,
			Digits::Big(digits) => digits.is_negative(),
		}
	}

	/// The part before the point, if it fits.
	pub fn to_i64(&self) -> Option<i64> {
		match self.truncate(0).digits {
			Digits::Small(digits) => i64::try_from(digits).ok(),
			Digits::Big(_) => None,
		}
	}

	/// The digits as they are with `scale` places, which must not be fewer.
	fn raised(&self, scale: u32) -> BigInt {
		match scale - self.scale {
			0 => self.digits(),
			more => self.digits() * &*power_of_ten(more),
		}
	}

	fn raised_small(&self, scale: u32) -> Option<i128> {
		match self.digits {
			Digits::Small(digits) if scale == self.scale => Some(digits),
			Digits::Small(digits) => digits.checked_mul(small_power(scale - self.scale)?),
			Digits::Big(_) => None,
		}
	}

	pub fn truncate(&self, scale: u32) -> Self {
		if scale >= self.scale {
			return self.clone();
		}
		let less = self.scale - scale;
		match &self.digits {
			Digits::Small(digits) => Self::small(small_power(less).map_or(0, |power| digits / power), scale),
			Digits::Big(digits) => Self::new(&**digits / &*power_of_ten(less), scale),
		}
	}

	pub fn negate(self) -> Self {
		let digits = match self.digits {
			Digits::Small(digits) if digits != i128::MIN => Digits::Small(-digits),
			_ => return Self::new(-self.digits(), self.scale),
		};
		Self { digits, scale: self.scale }
	}

	pub fn add(&self, other: &Self) -> Self {
		let scale = self.scale.max(other.scale);
		if let (Some(left), Some(right)) = (self.raised_small(scale), other.raised_small(scale))
			&& let Some(sum) = left.checked_add(right)
		{
			return Self::small(sum, scale);
		}
		Self::new(self.raised(scale) + other.raised(scale), scale)
	}

	pub fn subtract(&self, other: &Self) -> Self {
		let scale = self.scale.max(other.scale);
		if let (Some(left), Some(right)) = (self.raised_small(scale), other.raised_small(scale))
			&& let Some(difference) = left.checked_sub(right)
		{
			return Self::small(difference, scale);
		}
		Self::new(self.raised(scale) - other.raised(scale), scale)
	}

	fn multiply_exactly(&self, other: &Self) -> Self {
		let scale = self.scale + other.scale;
		match (&self.digits, &other.digits) {
			(Digits::Small(left), Digits::Small(right)) => match left.checked_mul(*right) {
				Some(product) => Self::small(product, scale),
				None => Self::new(BigInt::from(*left) * *right, scale),
			},
			(Digits::Big(big), Digits::Small(small)) | (Digits::Small(small), Digits::Big(big)) => {
				Self::new(&**big * *small, scale)
			},
			(Digits::Big(left), Digits::Big(right)) => Self::new(&**left * &**right, scale),
		}
	}

	pub fn multiply(&self, other: &Self, scale: u32) -> Self {
		self.multiply_exactly(other).truncate(scale.max(self.scale).max(other.scale))
	}

	/// `None` when dividing by zero.
	pub fn divide(&self, other: &Self, scale: u32) -> Option<Self> {
		if other.is_zero() {
			return None;
		}
		// Places to give the dividend so that whole-number division leaves `scale` of them.
		let wanted = u64::from(scale) + u64::from(other.scale);
		let have = u64::from(self.scale);
		let more = u32::try_from(wanted.saturating_sub(have)).unwrap_or(u32::MAX);
		let less = u32::try_from(have.saturating_sub(wanted)).unwrap_or(u32::MAX);
		if let (Digits::Small(left), Digits::Small(right)) = (&self.digits, &other.digits)
			&& let (Some(more), Some(less)) = (small_power(more), small_power(less))
			&& let (Some(left), Some(right)) = (left.checked_mul(more), right.checked_mul(less))
			&& let Some(quotient) = left.checked_div(right)
		{
			return Some(Self::small(quotient, scale));
		}
		let left = if more == 0 { self.digits() } else { self.digits() * &*power_of_ten(more) };
		let quotient = match &other.digits {
			Digits::Small(right) if less == 0 => left / *right,
			_ if less == 0 => left / other.digits(),
			_ => left / (other.digits() * &*power_of_ten(less)),
		};
		Some(Self::new(quotient, scale))
	}

	/// What is left of `self` after a division with `scale` places.
	pub fn remainder(&self, other: &Self, scale: u32) -> Option<Self> {
		let quotient = self.divide(other, scale)?;
		Some(self.subtract(&quotient.multiply_exactly(other)))
	}

	/// `None` when the result would be too large.
	fn raise_exactly(&self, exponent: u64) -> Option<Self> {
		let scale = u32::try_from(u64::from(self.scale).checked_mul(exponent)?).ok()?;
		let digits = self.digits();
		if digits.magnitude() <= &BigUint::one() {
			let digits = if exponent.is_multiple_of(2) { digits.abs() } else { digits };
			return Some(Self::new(digits, scale));
		}
		if digits.bits().checked_mul(exponent)? > MAX_POWER_BITS {
			return None;
		}
		Some(Self::new(digits.pow(u32::try_from(exponent).ok()?), scale))
	}

	pub fn raise(&self, exponent: i64, scale: u32) -> Result<Self, &'static str> {
		const TOO_LARGE: &str = "exponent too large in raise";
		if exponent == 0 {
			return Ok(Self::ONE);
		}
		let power = self.raise_exactly(exponent.unsigned_abs()).ok_or(TOO_LARGE)?;
		if exponent < 0 {
			return Self::ONE.divide(&power, scale).ok_or("divide by zero");
		}
		Ok(power.truncate(scale.max(self.scale)))
	}

	/// `None` for a negative number.
	pub fn square_root(&self, scale: u32) -> Option<Self> {
		if self.is_negative() {
			return None;
		}
		if self.is_zero() {
			return Some(Self::ZERO);
		}
		if self.compare(&Self::ONE) == Ordering::Equal {
			return Some(Self::ONE);
		}
		let scale = scale.max(self.scale);
		let radicand = self.digits() * &*power_of_ten(2 * scale - self.scale);
		Some(Self::new(radicand.sqrt(), scale))
	}

	pub fn compare(&self, other: &Self) -> Ordering {
		let scale = self.scale.max(other.scale);
		match (self.raised_small(scale), other.raised_small(scale)) {
			(Some(left), Some(right)) => left.cmp(&right),
			_ => self.raised(scale).cmp(&other.raised(scale)),
		}
	}

	/// How many digits the number is written with, not counting a zero before the point.
	pub fn length(&self) -> u32 {
		if self.is_zero() {
			return self.scale.max(1);
		}
		let count = match &self.digits {
			Digits::Small(digits) => digits.unsigned_abs().ilog10() + 1,
			Digits::Big(digits) => digits.magnitude().to_string().len() as u32,
		};
		count.max(self.scale)
	}

	/// Read a constant: digits up to `Z`, with at most one point.
	pub fn parse(text: &[u8], base: u32) -> Self {
		let point = text.iter().position(|byte| *byte == b'.').unwrap_or(text.len());
		let (whole, fraction) = (&text[..point], text.get(point + 1..).unwrap_or_default());
		let first = whole.iter().position(|byte| *byte != b'0').unwrap_or(whole.len());
		let whole = &whole[first..];
		let places = fraction.len() as u32;
		// A digit too large for the base counts as the largest one, except alone.
		let digit = |byte: u8| char::from(byte).to_digit(36).unwrap_or(0);
		if let ([only], []) = (whole, fraction) {
			return Self::small(i128::from(digit(*only)), 0);
		}
		if base == 10 {
			let digits = whole.iter().chain(fraction).map(|byte| digit(*byte).min(9) as u8);
			if whole.len() + fraction.len() <= 38 {
				return Self::small(digits.fold(0, |value, digit| value * 10 + i128::from(digit)), places);
			}
			return Self::new(whole_number(&digits.collect::<Vec<_>>(), 10), places);
		}
		let digits: Vec<u8> = whole.iter().map(|byte| digit(*byte).min(base - 1) as u8).collect();
		let whole = Self::new(whole_number(&digits, base), 0);
		if places == 0 { whole } else { whole.add(&Self::parse_fraction(fraction, base)) }
	}

	fn parse_fraction(text: &[u8], base: u32) -> Self {
		let digits: Vec<u8> =
			text.iter().map(|byte| char::from(*byte).to_digit(36).unwrap_or(0).min(base - 1) as u8).collect();
		let places = digits.len() as u32;
		let value = whole_number(&digits, base);
		if base == 10 {
			return Self::new(value, places);
		}
		Self::new(value * &*power_of_ten(places) / BigInt::from(base).pow(places), places)
	}

	/// The number as `bc` prints it.
	pub fn render(&self, base: u32) -> String {
		if self.is_zero() {
			return "0".to_owned();
		}
		let sign = if self.is_negative() { "-" } else { "" };
		if base == 10 {
			let digits = match &self.digits {
				Digits::Small(digits) => digits.unsigned_abs().to_string(),
				Digits::Big(digits) => digits.magnitude().to_string(),
			};
			let places = self.scale as usize;
			if places == 0 {
				return format!("{sign}{digits}");
			}
			let whole = digits.len().saturating_sub(places);
			return format!("{sign}{}.{:0>places$}", &digits[..whole], &digits[whole..]);
		}
		self.render_in(base, sign)
	}

	/// Above base 16 every digit is a decimal number of its own.
	fn render_in(&self, base: u32, sign: &str) -> String {
		let mut text = sign.to_owned();
		let unit = power_of_ten(self.scale);
		let (whole, mut fraction) = self.digits().abs().div_rem(&unit);
		for digit in split_digits(whole.magnitude(), base) {
			push_digit(&mut text, digit, base, true);
		}
		if self.scale == 0 {
			return text;
		}
		text.push('.');
		// As many digits as it takes to tell apart the numbers of this scale.
		let mut spaced = false;
		let mut reach = BigInt::one();
		while reach < *unit {
			let (digit, rest) = (fraction * base).div_rem(&unit);
			push_digit(&mut text, digit.to_u32().unwrap_or(0), base, spaced);
			spaced = true;
			fraction = rest;
			reach *= base;
		}
		text
	}
}

fn push_digit(text: &mut String, digit: u32, base: u32, spaced: bool) {
	match char::from_digit(digit, 16) {
		Some(digit) if base <= 16 => text.push(digit.to_ascii_uppercase()),
		_ => {
			let width = (base - 1).to_string().len();
			text.push_str(&format!("{}{digit:0width$}", if spaced { " " } else { "" }));
		},
	}
}

/// The digits of a whole number, the largest first; none for zero.
fn split_digits(number: &BigUint, base: u32) -> Vec<u32> {
	if number.is_zero() {
		return Vec::new();
	}
	if base <= 256 {
		return number.to_radix_be(base).into_iter().map(u32::from).collect();
	}
	let mut digits = Vec::new();
	let mut rest = number.clone();
	while !rest.is_zero() {
		digits.push((&rest % base).to_u32().unwrap_or(0));
		rest /= base;
	}
	digits.reverse();
	digits
}

/// The reverse, for bases up to 36.
fn whole_number(digits: &[u8], base: u32) -> BigInt {
	let magnitude = BigUint::from_radix_be(digits, base).unwrap_or_default();
	BigInt::from_biguint(Sign::Plus, magnitude)
}
