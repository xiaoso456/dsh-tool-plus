//! What is told about a file in front of its name.

use std::collections::HashMap;

use jiff::{
	Timestamp,
	fmt::strtime::{BrokenDownTime, Config, PosixCustom},
	tz::TimeZone,
};

use super::{
	entry::{Entry, Kind},
	platform,
};

/// The longest date that is printed, as many bytes.
const LONGEST_DATE: usize = 254;
/// Dates further away than this show the year in place of the time.
const HALF_A_YEAR: i64 = 365 * 86400 / 2;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SizeUnit {
	Bytes,
	/// `-h`: steps of 1024.
	Binary,
	/// `--si`: steps of 1000.
	Decimal,
}

#[derive(Default)]
pub struct Selection {
	pub inode: bool,
	pub device: bool,
	pub permissions: bool,
	pub user: bool,
	pub group: bool,
	pub size: Option<SizeUnit>,
	pub date: bool,
	/// A format for dates in place of the usual ones.
	pub date_format: Option<String>,
	/// Show when the file was last changed in any way, not when it was written.
	pub changed: bool,
}

impl Selection {
	pub fn any(&self) -> bool {
		self.inode || self.device || self.permissions || self.user || self.group || self.size.is_some() || self.date
	}
}

pub struct Field {
	pub key: &'static str,
	pub value: String,
	/// A number in JSON.
	pub number: bool,
	/// The least width in a column; to the left if negative. Nothing for what only
	/// JSON and XML have.
	width: Option<isize>,
}

impl Field {
	fn text(key: &'static str, value: String, width: isize) -> Self {
		Self { key, value, number: false, width: Some(width) }
	}

	fn number(key: &'static str, value: u64, width: isize) -> Self {
		Self { key, value: value.to_string(), number: true, width: Some(width) }
	}
}

pub struct Columns {
	selection: Selection,
	now: i64,
	zone: TimeZone,
	users: HashMap<u32, String>,
	groups: HashMap<u32, String>,
}

impl Columns {
	pub fn new(selection: Selection) -> Self {
		let now = Timestamp::now().as_second();
		Self { selection, now, zone: TimeZone::system(), users: HashMap::new(), groups: HashMap::new() }
	}

	pub fn fields(&mut self, entry: &Entry) -> Vec<Field> {
		let (selection, stat) = (&self.selection, &entry.stat);
		let mut fields = Vec::new();
		if selection.inode {
			fields.push(Field::number("inode", stat.inode, 7));
		}
		if selection.device {
			fields.push(Field::number("dev", stat.device, 3));
		}
		if selection.permissions {
			let mode = format!("{:04o}", entry.nature.mode);
			fields.push(Field { key: "mode", value: mode, number: false, width: None });
			fields.push(Field::text("prot", permissions(entry.nature.kind, entry.nature.mode), 0));
		}
		if selection.user {
			fields.push(Field::text("user", named(&mut self.users, stat.user, platform::user_name), -8));
		}
		if selection.group {
			fields.push(Field::text("group", named(&mut self.groups, stat.group, platform::group_name), -8));
		}
		match selection.size {
			Some(SizeUnit::Bytes) => fields.push(Field::number("size", entry.size, 11)),
			Some(unit) => fields.push(Field::text("size", size(entry.size, unit), 4)),
			None => {},
		}
		if selection.date {
			let time = if selection.changed { stat.changed } else { stat.modified };
			fields.push(Field::text("time", self.date(time), 0));
		}
		fields
	}

	/// The fields in brackets, as in front of a name.
	pub fn line(&mut self, entry: &Entry) -> String {
		let columns = self.fields(entry).into_iter().filter_map(|Field { value, width, .. }| {
			let width = width?;
			let space = width.unsigned_abs();
			Some(if width < 0 { format!("{value:<space$}") } else { format!("{value:>space$}") })
		});
		format!("[{}]", columns.collect::<Vec<_>>().join(" "))
	}

	/// The size of everything, for the report.
	pub fn total(&self, bytes: u64) -> String {
		match self.selection.size {
			Some(unit @ (SizeUnit::Binary | SizeUnit::Decimal)) => format!(" {:>4} used", size(bytes, unit)),
			_ => format!(" {bytes:>11} bytes used"),
		}
	}

	pub fn any(&self) -> bool {
		self.selection.any()
	}

	fn date(&self, time: Timestamp) -> String {
		let age = self.now - time.as_second();
		let format = match &self.selection.date_format {
			Some(format) => format,
			None if (0..HALF_A_YEAR).contains(&age) => "%b %e %H:%M",
			None => "%b %e  %Y",
		};
		let format = &known_to_c(format);
		let zoned = time.to_zoned(self.zone.clone());
		let mut text = String::new();
		let config = Config::new().custom(PosixCustom::new()).lenient(true);
		if BrokenDownTime::from(&zoned).format_with_config(&config, format, &mut text).is_err() {
			text.push_str(format);
		}
		text.truncate(text.floor_char_boundary(LONGEST_DATE));
		text
	}
}

/// A format without what the library has beyond `strftime`: that stays as text.
fn known_to_c(format: &str) -> String {
	const LETTERS: &str = "aAbBcCdDeFgGhHIjklmMnpPrRsStTuUVwWxXyYzZ%";
	let mut known = String::with_capacity(format.len());
	let mut rest = format;
	while let Some((before, directive)) = rest.split_once('%') {
		known.push_str(before);
		let letter = directive.trim_start_matches(|letter: char| letter.is_ascii_digit() || "_-^#EO".contains(letter));
		if letter.starts_with(|letter| LETTERS.contains(letter)) {
			let (directive, after) = directive.split_at(directive.len() - letter.len() + 1);
			known.push('%');
			// These ask for the forms of a locale, and there is but one here.
			known.extend(directive.chars().filter(|letter| !"EO".contains(*letter)));
			rest = after;
		} else {
			known.push_str("%%");
			rest = directive;
		}
	}
	known + rest
}

fn named(known: &mut HashMap<u32, String>, id: u32, find: fn(u32) -> Option<String>) -> String {
	known.entry(id).or_insert_with(|| find(id).unwrap_or_else(|| id.to_string())).clone()
}

/// As `ls -l` writes them.
fn permissions(kind: Kind, mode: u32) -> String {
	let mut text = String::with_capacity(10);
	text.push(match kind {
		Kind::Directory => 'd',
		Kind::Link => 'l',
		Kind::Fifo => 'p',
		Kind::Socket => 's',
		Kind::Block => 'b',
		Kind::Character => 'c',
		Kind::File | Kind::Missing => '-',
	});
	for (shift, special, marks) in [(6, 0o4000, ['s', 'S']), (3, 0o2000, ['s', 'S']), (0, 0o1000, ['t', 'T'])] {
		let bits = mode >> shift;
		text.push(if bits & 4 != 0 { 'r' } else { '-' });
		text.push(if bits & 2 != 0 { 'w' } else { '-' });
		text.push(match (bits & 1 != 0, mode & special != 0) {
			(true, true) => marks[0],
			(false, true) => marks[1],
			(true, false) => 'x',
			(false, false) => '-',
		});
	}
	text
}

/// With a decimal below ten. The limits of rounding are those of the original.
fn size(bytes: u64, unit: SizeUnit) -> String {
	let (step, units) = match unit {
		SizeUnit::Bytes => return bytes.to_string(),
		SizeUnit::Binary => (1024, *b"KMGTPE"),
		SizeUnit::Decimal => (1000, *b"kMGTPE"),
	};
	let (mut divisor, mut letter) = (1, None);
	for unit in units {
		if bytes / divisor < step {
			break;
		}
		divisor *= step;
		letter = Some(char::from(unit));
	}
	let Some(letter) = letter else { return bytes.to_string() };
	// What is less than a step of the unit below has no say.
	let parts = bytes / (divisor / step);
	let decimals = usize::from(parts + 52 < 10 * step);
	format!("{:.decimals$}{letter}", parts as f32 / step as f32)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn sizes_are_rounded_as_on_linux() {
		for (bytes, binary, decimal) in [
			(0, "0", "0"),
			(999, "999", "999"),
			(1000, "1000", "1.0k"),
			(1024, "1.0K", "1.0k"),
			(1050, "1.0K", "1.0k"),
			(1051, "1.0K", "1.1k"),
			(1150, "1.1K", "1.1k"),
			(9850, "9.6K", "9.9k"),
			(9947, "9.7K", "9.9k"),
			(9948, "9.7K", " 10k"),
			(10187, "9.9K", " 10k"),
			(10188, " 10K", " 10k"),
			(10752, " 10K", " 11k"),
			(999_500, "976K", "1000k"),
			(1_048_575, "1024K", "1.0M"),
			(1_610_612_736, "1.5G", "1.6G"),
		] {
			assert_eq!(size(bytes, SizeUnit::Binary), binary.trim(), "{bytes}");
			assert_eq!(size(bytes, SizeUnit::Decimal), decimal.trim(), "{bytes}");
		}
	}
}
