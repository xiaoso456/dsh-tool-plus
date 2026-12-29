//! Which bytes of an archive are used already. Members that share them are how a small
//! archive unpacks to more than any disk can take.

use std::collections::BTreeMap;

/// Starts and ends of what is used. Neighbours are joined.
#[derive(Default)]
pub struct Cover(BTreeMap<u64, u64>);

impl Cover {
	pub fn has(&self, at: u64) -> bool {
		self.0.range(..=at).next_back().is_some_and(|(_, end)| at < *end)
	}

	/// `false` if some of it is used already.
	pub fn add(&mut self, start: u64, end: u64) -> bool {
		if start >= end {
			return true;
		}
		if self.has(start) || self.0.range(start..end).next().is_some() {
			return false;
		}
		let end = self.0.remove(&end).unwrap_or(end);
		match self.0.range_mut(..start).next_back() {
			Some((_, last)) if *last == start => *last = end,
			_ => drop(self.0.insert(start, end)),
		}
		true
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn nothing_is_used_twice() {
		let mut cover = Cover::default();
		for (start, end, expected) in [
			(10, 20, true),
			(30, 40, true),
			(15, 16, false),
			(5, 11, false),
			(5, 50, false),
			(19, 25, false),
			(20, 30, true),
			(0, 10, true),
			(39, 41, false),
			(7, 7, true),
		] {
			assert_eq!(cover.add(start, end), expected, "{start}..{end}");
		}
		assert_eq!(cover.0.into_iter().collect::<Vec<_>>(), [(0, 40)]);
	}
}
