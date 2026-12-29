//! The kinds of UUIDs, as RFC 9562 lays them out.

use std::time::{SystemTime, UNIX_EPOCH};

use md5::{Digest, Md5};
use rand::random;
use sha1::Sha1;

#[derive(Debug, PartialEq, Eq)]
pub struct Uuid([u8; 16]);

impl Uuid {
	pub const DNS: Self = Self::known(0x10);
	pub const URL: Self = Self::known(0x11);
	pub const OID: Self = Self::known(0x12);
	pub const X500: Self = Self::known(0x14);

	/// The namespaces of the RFC differ in one byte.
	const fn known(byte: u8) -> Self {
		Self([0x6b, 0xa7, 0xb8, byte, 0x9d, 0xad, 0x11, 0xd1, 0x80, 0xb4, 0, 0xc0, 0x4f, 0xd4, 0x30, 0xc8])
	}

	/// The usual notation, and no other.
	pub fn parse(text: &str) -> Option<Self> {
		let digits: Vec<u8> = text.bytes().enumerate().filter(|(at, _)| !HYPHENS.contains(at)).map(|(_, byte)| byte).collect();
		let hyphens = HYPHENS.iter().all(|&at| text.as_bytes().get(at) == Some(&b'-'));
		let bytes = hex(&digits)?.try_into().ok()?;
		hyphens.then_some(Self(bytes))
	}

	pub fn random() -> Self {
		Self(random()).with_version(4)
	}

	pub fn v7() -> Self {
		let mut bytes: [u8; 16] = random();
		bytes[..6].copy_from_slice(&(since_1970() / 1_000_000).to_be_bytes()[10..]);
		Self(bytes).with_version(7)
	}

	pub fn md5(namespace: &Self, name: &[u8]) -> Self {
		Self(Md5::new().chain_update(namespace.0).chain_update(name).finalize().into()).with_version(3)
	}

	pub fn sha1(namespace: &Self, name: &[u8]) -> Self {
		let hash = Sha1::new().chain_update(namespace.0).chain_update(name).finalize();
		let mut bytes = [0; 16];
		bytes.copy_from_slice(&hash[..16]);
		Self(bytes).with_version(5)
	}

	fn with_version(mut self, version: u8) -> Self {
		self.0[6] = self.0[6] & 0x0f | version << 4;
		self.0[8] = self.0[8] & 0x3f | 0x80;
		self
	}

	pub fn write(&self, text: &mut Vec<u8>) {
		const DIGITS: &[u8; 16] = b"0123456789abcdef";
		for (at, byte) in self.0.iter().enumerate() {
			if matches!(at, 4 | 6 | 8 | 10) {
				text.push(b'-');
			}
			text.extend([DIGITS[usize::from(byte >> 4)], DIGITS[usize::from(byte & 15)]]);
		}
	}
}

/// Where the notation has them.
const HYPHENS: [usize; 4] = [8, 13, 18, 23];

/// The bytes that pairs of hexadecimal digits stand for.
pub fn hex(digits: &[u8]) -> Option<Vec<u8>> {
	let digit = |byte: u8| char::from(byte).to_digit(16).and_then(|digit| u8::try_from(digit).ok());
	let (pairs, []) = digits.as_chunks::<2>() else { return None };
	pairs.iter().map(|&[high, low]| Some(digit(high)? << 4 | digit(low)?)).collect()
}

/// In nanoseconds.
fn since_1970() -> u128 {
	SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()
}

/// The time in the units of versions 1 and 6, which are so short that each UUID of a
/// run gets one of its own.
pub struct Clock {
	now: u64,
	sequence: [u8; 2],
	/// Random, marked as such. The original tells the hardware address of the computer.
	node: [u8; 6],
}

impl Clock {
	/// From 1582-10-15 to 1970, in 100 ns.
	const BEFORE_1970: u64 = 0x01b2_1dd2_1381_4000;

	pub fn start() -> Self {
		let mut node: [u8; 6] = random();
		node[0] |= 1;
		let now = u64::try_from(since_1970() / 100).unwrap_or_default().wrapping_add(Self::BEFORE_1970);
		Self { now, sequence: random(), node }
	}

	pub fn v1(&self, index: u32) -> Uuid {
		let time = self.now + u64::from(index);
		let [a, b, c, d, e, f, g, h] = time.to_be_bytes();
		self.with_time([e, f, g, h, c, d, a, b]).with_version(1)
	}

	pub fn v6(&self, index: u32) -> Uuid {
		let time = self.now + u64::from(index);
		// The last 12 bits come after those of the version.
		let time = time << 4 & !0xffff | time & 0x0fff;
		self.with_time(time.to_be_bytes()).with_version(6)
	}

	fn with_time(&self, time: [u8; 8]) -> Uuid {
		let mut bytes = [0; 16];
		bytes[..8].copy_from_slice(&time);
		bytes[8..10].copy_from_slice(&self.sequence);
		bytes[10..].copy_from_slice(&self.node);
		Uuid(bytes)
	}
}
