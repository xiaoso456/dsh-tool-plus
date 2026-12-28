//! The table of `--list`, and how a ratio is written.

use std::io::{self, Write};

use jiff::{Timestamp, tz::TimeZone};

pub struct Row {
	pub method: &'static str,
	pub crc: Option<u32>,
	/// Seconds since 1970.
	pub time: Option<i64>,
	pub compressed: u64,
	pub uncompressed: u64,
	pub overhead: u64,
	pub name: String,
}

/// How much smaller the data became, without the bytes around it.
pub fn ratio(uncompressed: u64, compressed: u64, overhead: u64) -> String {
	let saved = uncompressed as f64 - (compressed.saturating_sub(overhead)) as f64;
	let percent = if uncompressed == 0 { 0.0 } else { saved * 100.0 / uncompressed as f64 };
	format!("{percent:5.1}%")
}

pub struct Table {
	verbose: bool,
	quiet: bool,
	rows: usize,
	compressed: u64,
	uncompressed: u64,
	last_overhead: u64,
}

impl Table {
	pub fn new(verbose: bool, quiet: bool) -> Self {
		Self { verbose, quiet, rows: 0, compressed: 0, uncompressed: 0, last_overhead: 0 }
	}

	pub fn add(&mut self, row: &Row, out: &mut dyn Write) -> io::Result<()> {
		if self.rows == 0 && !self.quiet {
			if self.verbose {
				write!(out, "method  crc     date  time  ")?;
			}
			writeln!(out, "         compressed        uncompressed  ratio uncompressed_name")?;
		}
		self.rows += 1;
		self.compressed += row.compressed;
		self.uncompressed += row.uncompressed;
		self.last_overhead = row.overhead;
		if self.verbose {
			let crc = row.crc.unwrap_or(u32::MAX);
			let time = row
				.time
				.and_then(|time| Timestamp::from_second(time).ok())
				.map_or_else(|| "??? ?? ??:??".to_owned(), |time| time.to_zoned(TimeZone::system()).strftime("%b %e %H:%M").to_string());
			write!(out, "{:<5} {crc:08x} {time} ", row.method)?;
		}
		let ratio = ratio(row.uncompressed, row.compressed, row.overhead);
		writeln!(out, "{:>19} {:>19} {ratio} {}", row.compressed, row.uncompressed, row.name)
	}

	/// One file needs no sum.
	pub fn finish(&self, out: &mut dyn Write) -> io::Result<()> {
		if self.rows < 2 || self.quiet {
			return Ok(());
		}
		if self.verbose {
			write!(out, "{:28}", "")?;
		}
		let ratio = ratio(self.uncompressed, self.compressed, self.last_overhead);
		writeln!(out, "{:>19} {:>19} {ratio} (totals)", self.compressed, self.uncompressed)
	}
}
