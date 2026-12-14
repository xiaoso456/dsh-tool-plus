//! Human-readable byte size formatting for `tree` (replaces `uucore::format::human`).

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SizeFormat {
	Binary,
	Decimal,
}

/// Format a byte count using GNU-style 1-decimal units (`K`, `M`, `G`, `T`, `P`, `E`).
pub fn human_readable(size: u64, format: SizeFormat) -> String {
	let (base, suffixes): (f64, &[&str]) = match format {
		SizeFormat::Binary => (1024.0, &["", "K", "M", "G", "T", "P", "E"]),
		SizeFormat::Decimal => (1000.0, &["", "k", "M", "G", "T", "P", "E"]),
	};
	if (size as f64) < base {
		return size.to_string();
	}
	let mut value = size as f64;
	let mut idx = 0usize;
	while value >= base && idx + 1 < suffixes.len() {
		value /= base;
		idx += 1;
	}
	// Round up to 1 decimal place for values < 10, whole number for >= 10, matching GNU/uucore.
	if value < 10.0 {
		let rounded = (value * 10.0).ceil() / 10.0;
		if rounded >= 10.0 {
			format!("{:.0}{}", rounded, suffixes[idx])
		} else {
			format!("{rounded:.1}{}", suffixes[idx])
		}
	} else {
		format!("{:.0}{}", value.ceil(), suffixes[idx])
	}
}
