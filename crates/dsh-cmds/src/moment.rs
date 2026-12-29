//! Times as archives keep them: in steps of two seconds, in local time.

use std::time::SystemTime;

use chrono::{DateTime, Datelike, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, TimeZone, Timelike, Utc};

/// Date and time packed into numbers that sort like the times they stand for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct DosTime(u32);

impl DosTime {
	const FIRST: Self = Self(1 << 21 | 1 << 16);
	const LAST: Self = Self(127 << 25 | 12 << 21 | 31 << 16 | 23 << 11 | 59 << 5 | 29);

	/// Midnight of a day after 1979.
	pub const fn from_parts(year: u32, month: u32, day: u32) -> Self {
		Self((year - 1980) << 25 | month << 21 | day << 16)
	}

	fn of(time: NaiveDateTime) -> Self {
		match time.year() {
			..1980 => Self::FIRST,
			2108.. => Self::LAST,
			year => {
				let date = ((year - 1980).cast_unsigned() << 9) | (time.month() << 5) | time.day();
				Self((date << 16) | (time.hour() << 11) | (time.minute() << 5) | (time.second() / 2))
			},
		}
	}

	/// Midnight of a date written as `mmddyyyy` or `yyyy-mm-dd`.
	pub fn read_date(text: &str) -> Option<Self> {
		let numbers = |parts: [Option<&str>; 3]| -> Option<[u32; 3]> {
			let [first, second, third] = parts.map(|part| part.and_then(|part| part.parse().ok()));
			Some([first?, second?, third?])
		};
		let (year, month, day) = if let [year, month, day] = text.split('-').collect::<Vec<_>>()[..] {
			let [year, month, day] = numbers([Some(year), Some(month), Some(day)])?;
			(year, month, day)
		} else {
			let [month, day, year] = numbers([text.get(..2), text.get(2..4), text.get(4..)])?;
			(year, month, day)
		};
		if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
			return None;
		}
		Some(match year {
			..1980 => Self::FIRST,
			2108.. => Self::LAST,
			year => Self::from_parts(year, month, day),
		})
	}

	pub fn from_archive(time: ::zip::DateTime) -> Self {
		Self(u32::from(time.datepart()) << 16 | u32::from(time.timepart()))
	}

	pub fn for_archive(self) -> ::zip::DateTime {
		let [date, time] = [self.0 >> 16, self.0 & 0xffff].map(|half| half.try_into().unwrap_or(0));
		::zip::DateTime::try_from_msdos(date, time).unwrap_or_default()
	}

	/// As the 32 bits that archives have for it, which may be no real date.
	pub fn from_bits(bits: u32) -> Self {
		Self(bits)
	}

	pub fn bits(self) -> u32 {
		self.0
	}

	/// Year, month, day, hour, minute and second, as they are written there.
	pub fn parts(self) -> [u32; 6] {
		let part = |shift: u32, bits: u32| self.0 >> shift & ((1 << bits) - 1);
		[1980 + part(25, 7), part(21, 4), part(16, 5), part(11, 5), part(5, 6), part(0, 5) * 2]
	}

	/// The time it stands for here. What is beyond a month or a day runs into the
	/// next one, and what has no date at all is from the day before the first.
	pub fn seconds(self) -> Option<i64> {
		let [year, month, day, hour, minute, second] = self.parts().map(i64::from);
		let months = year * 12 + month.max(1) - 1;
		let first = NaiveDate::from_ymd_opt(i32::try_from(months / 12).ok()?, u32::try_from(months % 12 + 1).ok()?, 1)?;
		let seconds = (((day - 1) * 24 + hour) * 60 + minute) * 60 + second;
		let time = first.and_time(NaiveTime::MIN) + TimeDelta::seconds(seconds);
		// Clocks that are set forward skip an hour.
		let local = |time: NaiveDateTime| Local.from_local_datetime(&time).earliest();
		Some(local(time).or_else(|| local(time + TimeDelta::hours(1)))?.timestamp())
	}
}

/// Year, month, day, hour, minute and second of a time in seconds, here or in UTC.
pub fn calendar(seconds: i64, utc: bool) -> Option<[u32; 6]> {
	let time = DateTime::<Utc>::from_timestamp(seconds, 0)?;
	let time = if utc { time.naive_utc() } else { time.with_timezone(&Local).naive_local() };
	let year = time.year().try_into().ok()?;
	Some([year, time.month(), time.day(), time.hour(), time.minute(), time.second()])
}

/// When a file was changed.
#[derive(Clone, Copy, Debug)]
pub struct Moment {
	pub seconds: i64,
	pub dos: DosTime,
}

/// Archives round up, so that nothing in them looks older than it is.
pub fn round_up(seconds: i64) -> i64 {
	seconds.saturating_add(1) & !1
}

impl Moment {
	pub fn from_seconds(seconds: i64) -> Self {
		let local = DateTime::from_timestamp(round_up(seconds), 0).map(|time| time.with_timezone(&Local).naive_local());
		Self { seconds, dos: local.map_or(DosTime::FIRST, DosTime::of) }
	}
}

impl From<SystemTime> for Moment {
	fn from(time: SystemTime) -> Self {
		Self::from_seconds(DateTime::<Local>::from(time).timestamp())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn dates_are_read_in_both_forms() {
		assert_eq!(DosTime::read_date("01022024"), DosTime::read_date("2024-01-02"));
		assert!(DosTime::read_date("2024-01-02") < DosTime::read_date("2024-02-01"));
		assert!(DosTime::read_date("2024-01-31") < DosTime::read_date("2025-01-01"));
		for bad in ["13452024", "2024-13-01", "2024-00-01", "today", "", "0102", "2024-01"] {
			assert_eq!(DosTime::read_date(bad), None, "{bad}");
		}
	}

	#[test]
	fn times_survive_an_archive() {
		let moment = Moment::from_seconds(1_704_164_645);
		assert_eq!(moment.dos.seconds(), Some(1_704_164_646));
		assert_eq!(DosTime::from_archive(moment.dos.for_archive()), moment.dos);
		assert_eq!(Moment::from_seconds(0).dos, DosTime::FIRST);
		assert_eq!(Moment::from_seconds(10_000_000_000).dos, DosTime::LAST);
		let of = |text: &str| DosTime::read_date(text).and_then(DosTime::seconds);
		assert_eq!(DosTime::from_bits(0).seconds(), of("1980-01-01").map(|first| first - 86_400));
	}
}
