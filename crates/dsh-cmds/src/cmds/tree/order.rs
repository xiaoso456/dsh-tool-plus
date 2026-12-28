//! In which order the files of a directory are listed.

use std::cmp::Ordering;

use super::entry::Entry;

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Key {
	#[default]
	Name,
	Version,
	Size,
	Modified,
	Changed,
	/// As the system gives them.
	None,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Group {
	DirectoriesFirst,
	FilesFirst,
}

#[derive(Clone, Copy, Default)]
pub struct Order {
	pub key: Key,
	pub reverse: bool,
	pub group: Option<Group>,
}

impl Order {
	pub fn sort(&self, entries: &mut [Entry]) {
		if self.key != Key::None {
			entries.sort_by(|a, b| self.grouped(a, b).then_with(|| self.compared(a, b)));
		}
	}

	fn grouped(&self, a: &Entry, b: &Entry) -> Ordering {
		let (a, b) = (a.leads_to_directory(), b.leads_to_directory());
		match self.group {
			Some(Group::DirectoriesFirst) => b.cmp(&a),
			Some(Group::FilesFirst) => a.cmp(&b),
			None => Ordering::Equal,
		}
	}

	fn compared(&self, a: &Entry, b: &Entry) -> Ordering {
		let first = match self.key {
			Key::Name | Key::None => Ordering::Equal,
			Key::Version => versions(a.name(), b.name()),
			Key::Size => b.size.cmp(&a.size),
			Key::Modified => a.stat.modified.cmp(&b.stat.modified),
			Key::Changed => a.stat.changed.cmp(&b.stat.changed),
		};
		let order = first.then_with(|| a.name().cmp(b.name()));
		if self.reverse { order.reverse() } else { order }
	}
}

/// Compares names with numbers in them by the numbers. Digits behind a zero are
/// those of a fraction, so that 01 comes before 1 and 09 before 1.
fn versions(a: &[u8], b: &[u8]) -> Ordering {
	let same = a.iter().zip(b).take_while(|(a, b)| a == b).count();
	let digits = |text: &[u8]| text.iter().take_while(|byte| byte.is_ascii_digit()).count();
	let (rest_a, rest_b) = (&a[same..], &b[same..]);
	let (more_a, more_b) = (digits(rest_a), digits(rest_b));
	let before = &a[same - a[..same].iter().rev().take_while(|byte| byte.is_ascii_digit()).count()..same];
	let by_length = if before.is_empty() {
		more_a > 0 && more_b > 0 && rest_a[0] != b'0' && rest_b[0] != b'0'
	} else {
		before[0] != b'0'
	};
	if by_length && more_a != more_b {
		return more_a.cmp(&more_b);
	}
	if !before.is_empty() && before.iter().all(|digit| *digit == b'0') && (more_a > 0) != (more_b > 0) {
		return (more_b > 0).cmp(&(more_a > 0));
	}
	rest_a.cmp(rest_b)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn versions_come_in_the_order_of_their_numbers() {
		for ordered in [
			&["000", "00", "01", "010", "09", "0", "1", "9", "10"][..],
			&["v001", "v01", "v1", "v1.9", "v1.10", "v1a", "v2", "v10"],
			&["file-2", "file-10", "file_1"],
		] {
			for (index, a) in ordered.iter().enumerate() {
				for (other, b) in ordered.iter().enumerate() {
					assert_eq!(versions(a.as_bytes(), b.as_bytes()), index.cmp(&other), "{a} {b}");
				}
			}
		}
	}
}
