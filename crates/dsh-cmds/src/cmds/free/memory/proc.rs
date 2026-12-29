//! From `/proc/meminfo`.

use std::{collections::HashMap, fs};

use super::{Memory, Part};
use crate::host::strerror;

const FILE: &str = "/proc/meminfo";

pub fn memory() -> Result<Memory, String> {
	let text = fs::read_to_string(FILE).map_err(|error| format!("{FILE}: {}", strerror(&error)))?;
	Ok(parse(&text))
}

fn parse(text: &str) -> Memory {
	let numbers: HashMap<&str, u64> = text.lines().filter_map(number).collect();
	let known = |name: &str| numbers.get(name).copied();
	let get = |name: &str| known(name).unwrap_or_default();

	let (total, free) = (get("MemTotal"), get("MemFree"));
	Memory {
		total,
		free,
		// Old kernels do not tell, and containers may tell more than there is.
		available: known("MemAvailable").filter(|&available| available <= total).unwrap_or(free),
		shared: get("Shmem"),
		buffers: get("Buffers"),
		cached: get("Cached") + get("SReclaimable"),
		swap: Part::new(get("SwapTotal"), get("SwapFree")),
		// All of it is low where the kernel makes no difference.
		low: Part::new(known("LowTotal").unwrap_or(total), known("LowFree").unwrap_or(free)),
		high: Part::new(get("HighTotal"), get("HighFree")),
		commit_limit: get("CommitLimit"),
		committed: get("Committed_AS"),
	}
}

/// `MemTotal:  8077860 kB`
fn number(line: &str) -> Option<(&str, u64)> {
	let (name, value) = line.split_once(':')?;
	let kilobytes: u64 = value.split_whitespace().next()?.parse().ok()?;
	Some((name, kilobytes.saturating_mul(1024)))
}

#[cfg(test)]
mod tests {
	use super::parse;

	/// Total, used, free, available and cached in KiB, as procps-ng 4.0.8 shows them.
	#[test]
	fn does_without_what_the_kernel_does_not_tell() {
		const BASE: &str = "MemTotal: 8077860 kB\nMemFree: 1695216 kB\nCached: 3516456 kB\n";
		for (more, expected) in [
			("MemAvailable: 6020792 kB\nSReclaimable: 600000 kB\n", [8077860, 2057068, 1695216, 6020792, 4116456]),
			("", [8077860, 6382644, 1695216, 1695216, 3516456]),
			// More than there is.
			("MemAvailable: 9000000 kB\n", [8077860, 6382644, 1695216, 1695216, 3516456]),
		] {
			let memory = parse(&format!("{BASE}{more}"));
			let shown = [memory.total, memory.used(), memory.free, memory.available, memory.cached].map(|bytes| bytes / 1024);
			assert_eq!(shown, expected, "{more}");
		}
	}

	#[test]
	fn takes_all_memory_as_low_unless_told_otherwise() {
		for (more, low, high) in [
			("", [100, 90, 10], [0, 0, 0]),
			("LowTotal: 60 kB\nLowFree: 2 kB\nHighTotal: 40 kB\nHighFree: 8 kB\n", [60, 58, 2], [40, 32, 8]),
		] {
			let memory = parse(&format!("MemTotal: 100 kB\nMemFree: 10 kB\n{more}"));
			let shown = [memory.low, memory.high].map(|part| [part.total, part.used, part.free].map(|bytes| bytes / 1024));
			assert_eq!(shown, [low, high], "{more}");
		}
	}
}
