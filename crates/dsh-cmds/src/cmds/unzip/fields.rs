//! The extra fields of an entry: blocks of data, each with a number that tells its kind.

use super::bytes::{u16_at, u32_at, u64_at};
use crate::moment::DosTime;

pub const ZIP64: u16 = 0x0001;
pub const AES: u16 = 0x9901;
pub const TIMES: u16 = 0x5455;
pub const UNICODE_NAME: u16 = 0x7075;
pub const PKWARE_VMS: u16 = 0x000c;
pub const PKWARE_UNIX: u16 = 0x000d;
pub const UNIX: u16 = 0x5855;
pub const UNIX_2: u16 = 0x7855;
pub const UNIX_3: u16 = 0x7875;
pub const ASI_UNIX: u16 = 0x756e;

/// The blocks up to the first one that claims to be longer than what is there.
pub struct Fields<'a>(pub &'a [u8]);

impl<'a> Iterator for Fields<'a> {
	type Item = (u16, &'a [u8]);

	fn next(&mut self) -> Option<Self::Item> {
		let (head, rest) = self.0.split_at_checked(4)?;
		let (data, rest) = rest.split_at_checked(u16_at(head, 2).into())?;
		self.0 = rest;
		Some((u16_at(head, 0), data))
	}
}

pub fn find(extra: &[u8], wanted: u16) -> Option<&[u8]> {
	Fields(extra).find(|(id, _)| *id == wanted).map(|(_, data)| data)
}

/// Sizes and places that are too large for the header, which has nothing but ones for them.
#[derive(Debug, PartialEq, Eq)]
pub struct Large<'a> {
	pub size: &'a mut u64,
	pub packed: &'a mut u64,
	pub offset: Option<&'a mut u64>,
	pub disk: Option<&'a mut u32>,
}

/// The field has less than the header promises.
pub struct Incomplete;

impl Large<'_> {
	pub fn fill(self, extra: &[u8]) -> Result<(), Incomplete> {
		const ONES: u64 = u32::MAX as u64;
		let Some(mut data) = find(extra, ZIP64) else { return Ok(()) };
		let mut take = |count: usize| {
			let (head, rest) = data.split_at_checked(count).ok_or(Incomplete)?;
			data = rest;
			Ok(head)
		};
		for value in [Some(self.size), Some(self.packed), self.offset].into_iter().flatten() {
			if *value == ONES {
				*value = u64_at(take(8)?, 0);
			}
		}
		if let Some(disk) = self.disk.filter(|disk| **disk == u16::MAX.into()) {
			*disk = u32_at(take(4)?, 0);
		}
		Ok(())
	}
}

/// What the fields know about a file on Unix.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stamps {
	pub modified: Option<i64>,
	pub accessed: Option<i64>,
	pub changed: Option<i64>,
	/// User and group.
	pub owner: Option<(u64, u64)>,
}

/// 2038-01-18, close to where 32 bits with a sign end.
const LATE: DosTime = DosTime::from_parts(2038, 1, 18);

/// Which kind of field the owner came from. Later kinds win over earlier ones.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Generation {
	First,
	Second,
	Third,
}

impl Stamps {
	/// `central` tells that the fields come from the directory, where only one time is kept.
	pub fn read(extra: &[u8], central: bool, dos: DosTime) -> Self {
		let mut stamps = Self::default();
		let mut generation = Generation::First;
		// Without a sign, high numbers are times after 2038. Some programs meant times
		// before 1970; the time in the header tells which.
		let plausible = |seconds: u32| (seconds < 1 << 31 || dos >= LATE).then_some(i64::from(seconds));
		for (id, data) in Fields(extra) {
			match id {
				TIMES => {
					generation = generation.max(Generation::Second);
					stamps.set_times(None, None, None);
					let Some((flags, mut rest)) = data.split_first() else { continue };
					let mut take = |bit: u8| {
						let (time, after) = (flags & bit != 0).then_some(rest)?.split_at_checked(4)?;
						rest = after;
						Some(u32_at(time, 0))
					};
					let modified = take(1);
					if modified.is_some_and(|time| plausible(time).is_none()) {
						continue;
					}
					stamps.modified = modified.map(i64::from);
					if !central {
						stamps.accessed = take(2).and_then(plausible);
						stamps.changed = take(4).and_then(plausible);
					}
				},
				UNIX_2 if generation <= Generation::Second => {
					generation = Generation::Second;
					stamps.owner = (data.len() == 4).then(|| (u16_at(data, 0).into(), u16_at(data, 2).into()));
				},
				UNIX_3 => {
					generation = Generation::Third;
					stamps.owner = read_owner(data);
				},
				UNIX | PKWARE_UNIX if data.len() >= 8 && generation == Generation::First => {
					let (accessed, modified) = (plausible(u32_at(data, 0)), plausible(u32_at(data, 4)));
					stamps.set_times(modified, modified.and(accessed), None);
					if data.len() >= 12 {
						stamps.owner = Some((u16_at(data, 8).into(), u16_at(data, 10).into()));
					}
				},
				_ => {},
			}
		}
		stamps
	}

	fn set_times(&mut self, modified: Option<i64>, accessed: Option<i64>, changed: Option<i64>) {
		(self.modified, self.accessed, self.changed) = (modified, accessed, changed);
	}
}

/// Numbers of any length, each after a byte that tells it.
pub fn read_owner(data: &[u8]) -> Option<(u64, u64)> {
	let mut data = data.strip_prefix(&[1])?;
	let mut take = || {
		let (length, rest) = data.split_first()?;
		let (number, rest) = rest.split_at_checked((*length).into())?;
		data = rest;
		let number = number.iter().rposition(|byte| *byte != 0).map_or(&[][..], |last| &number[..=last]);
		let mut all = [0; 8];
		all.get_mut(..number.len())?.copy_from_slice(number);
		Some(u64::from_le_bytes(all))
	};
	Some((take()?, take()?))
}

/// What fields of other programs say about the permissions, when the header has nothing.
pub enum Permissions {
	Known(u32),
	/// They are somewhere in there, but nobody knows how to read them.
	Unreadable,
}

pub fn permissions(extra: &[u8]) -> Option<Permissions> {
	Fields(extra).find_map(|(id, data)| match id {
		ASI_UNIX if data.len() >= 6 => Some(Permissions::Known(u16_at(data, 4).into())),
		ASI_UNIX | PKWARE_VMS => Some(Permissions::Unreadable),
		_ => None,
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	fn field(id: u16, data: &[u8]) -> Vec<u8> {
		let length = u16::try_from(data.len()).unwrap();
		[&id.to_le_bytes()[..], &length.to_le_bytes(), data].concat()
	}

	#[test]
	fn times_and_owners_come_from_the_newest_field() {
		let (early, late) = (DosTime::from_parts(2024, 1, 2), DosTime::from_parts(2050, 1, 2));
		let old = field(UNIX, &[&9u32.to_le_bytes()[..], &8u32.to_le_bytes(), &[1, 0, 2, 0]].concat());
		let times = field(TIMES, &[&[3][..], &100u32.to_le_bytes(), &200u32.to_le_bytes()].concat());
		let far = field(TIMES, &[&[1][..], &0xf000_0000u32.to_le_bytes()].concat());
		let owner = field(UNIX_3, &[1, 4, 0xe8, 3, 0, 0, 2, 5, 0]);
		let stamps = |modified, accessed, owner| Stamps { modified, accessed, changed: None, owner };
		let cases = [
			(vec![], true, early, stamps(None, None, None)),
			(old.clone(), false, early, stamps(Some(8), Some(9), Some((1, 2)))),
			(times.clone(), false, early, stamps(Some(100), Some(200), None)),
			(times.clone(), true, early, stamps(Some(100), None, None)),
			([times.clone(), owner.clone()].concat(), true, early, stamps(Some(100), None, Some((1000, 5)))),
			([times.clone(), old.clone()].concat(), true, early, stamps(Some(100), None, None)),
			([owner, field(UNIX_2, &[1, 0, 2, 0])].concat(), true, early, stamps(None, None, Some((1000, 5)))),
			(far.clone(), true, early, stamps(None, None, None)),
			(far, true, late, stamps(Some(0xf000_0000), None, None)),
			(times[..8].to_vec(), true, early, stamps(None, None, None)),
		];
		for (at, (extra, central, dos, expected)) in cases.into_iter().enumerate() {
			assert_eq!(Stamps::read(&extra, central, dos), expected, "case {at}");
		}
	}

	#[test]
	fn owners_of_any_length_are_read() {
		assert_eq!(read_owner(&[1, 1, 7, 1, 8]), Some((7, 8)));
		assert_eq!(read_owner(&[1, 10, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 8]), Some((7, 8)));
		for bad in [&[][..], &[2, 1, 7, 1, 8], &[1, 9, 7], &[1, 1, 7]] {
			assert_eq!(read_owner(bad), None, "{bad:?}");
		}
	}
}
