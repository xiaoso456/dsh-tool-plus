//! `-l` and `-v`, and the time for `-T`.

use super::{
	archive::Entry,
	console::{Code, Console, plural, shown},
	directory::Directory,
	method,
	names::{Naming, Traits, is_directory},
};
use crate::moment::calendar;

/// What was saved in tenths of a percent, less than nothing if the data grew.
pub fn saved(size: u64, packed: u64) -> i64 {
	if size == 0 {
		return 0;
	}
	let (size, packed) = (i128::from(size), i128::from(packed));
	// As the original rounds, which avoids large numbers.
	let (unit, factor) = if size > 2_000_000 { (size / 1000, 1) } else { (size, 1000) };
	let part = |difference: i128| i64::try_from((factor * difference + unit / 2) / unit).unwrap_or(i64::MAX);
	if size >= packed { part(size - packed) } else { -part(packed - size) }
}

fn percent(size: u64, packed: u64) -> String {
	let saved = saved(size, packed);
	let sign = if saved < 0 { "-" } else { "" };
	format!("{sign}{}%", (saved.abs() + 5) / 10)
}

/// Prints a comment without what a terminal would take for a command, and ends the line.
pub fn show_comment(text: &str, console: &mut Console) {
	let text = text.split('\0').next().unwrap_or_default();
	console.say(text.replace(['\r', '\x13'], "").replace('\x1b', "^["));
	console.end_line();
}

pub struct Listing<'a> {
	pub naming: &'a Naming,
	pub long: bool,
	pub quiet: u32,
}

impl Listing<'_> {
	pub fn show(&self, directory: &mut Directory, console: &mut Console) -> Code {
		if self.quiet < 2 {
			self.show_heading(console);
		}
		let (mut count, mut size, mut packed) = (0, 0u64, 0u64);
		loop {
			let listed = match directory.next(console) {
				Ok(Some(listed)) => listed,
				Ok(None) => break,
				Err(code) => return code,
			};
			if listed.wanted {
				count += 1;
				size = size.wrapping_add(listed.entry.size);
				packed = packed.wrapping_add(listed.entry.packed_data());
				self.show_entry(&listed.entry, &listed.name, listed.traits, console);
			}
		}
		if self.quiet < 2 {
			let files = format!("{count} file{}\n", plural(count));
			console.say(if self.long {
				let gap = " ".repeat(28);
				let lines = format!("--------          -------  ---{}-------\n", " ".repeat(28));
				format!("{lines}{size:>8}         {packed:>8} {:>4}{gap}{files}", percent(size, packed))
			} else {
				format!("---------{0}-------\n{size:>9}{0}{files}", " ".repeat(21))
			});
		}
		let code = directory.conclude(console);
		if count == 0 { Code::Nothing } else { code }
	}

	fn show_heading(&self, console: &mut Console) {
		let (first, second) = if self.long {
			(
				" Length   Method    Size  Cmpr    Date    Time   CRC-32   Name",
				"--------  ------  ------- ---- ---------- ----- --------  ----",
			)
		} else {
			("  Length      Date    Time    Name", "---------  ---------- -----   ----")
		};
		console.say(if self.naming.lowercase > 0 {
			format!("{first} (\"^\" ==> case\n{second}   conversion)\n")
		} else {
			format!("{first}\n{second}\n")
		});
	}

	fn show_entry(&self, entry: &Entry, name: &str, traits: Traits, console: &mut Console) {
		let local = entry.modified().and_then(|seconds| calendar(seconds, false));
		let [year, month, day, hour, minute, _] = local.unwrap_or_else(|| entry.time.parts());
		let date = format!("{year:02}-{month:02}-{day:02} {hour:02}:{minute:02}");
		let mark = if traits.lowercase { '^' } else { ' ' };
		let (size, packed, name) = (entry.size, entry.packed_data(), shown(name));
		console.say(if self.long {
			let (method, saved) = (method::in_list(entry), percent(size, packed));
			format!("{size:>8}  {method:<7}{packed:>8} {saved:>4} {date} {:08x} {mark}{name}\n", entry.crc)
		} else {
			format!("{size:>9}  {date}  {mark}{name}\n")
		});
		if self.quiet == 0 && !entry.comment.is_empty() {
			show_comment(&self.naming.decode_comment(&entry.comment, traits), console);
		}
	}
}

/// The time of the latest file, and `None` if there are no files.
pub fn latest(directory: &mut Directory, console: &mut Console) -> (Option<i64>, Code) {
	let mut latest = None;
	let code = loop {
		let listed = match directory.next(console) {
			Ok(Some(listed)) => listed,
			Ok(None) => break directory.conclude(console),
			Err(code) => break code,
		};
		if listed.wanted && !is_directory(&listed.name, listed.entry.host) {
			let time = listed.entry.modified().or_else(|| listed.entry.time.seconds()).unwrap_or(0);
			latest = latest.max(Some(time.max(0)));
		}
	};
	(latest, if latest.is_none() { code.max(Code::Nothing) } else { code })
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn savings_are_rounded_as_in_the_original() {
		for (size, packed, expected) in [
			(0, 5, "0%"),
			(100, 100, "0%"),
			(3, 1, "67%"),
			(5, 7, "-40%"),
			(1000, 4, "100%"),
			(44_004, 13_041, "70%"),
			(6_000_000, 2_000_000, "67%"),
			(u64::MAX, 0, "100%"),
		] {
			assert_eq!(percent(size, packed), expected, "{size} {packed}");
		}
	}
}
