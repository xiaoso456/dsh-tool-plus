//! From Windows, which counts differently: it has no buffers, and does not tell how
//! much is shared.

use std::io;

use windows_sys::Win32::System::{
	ProcessStatus::{GetPerformanceInfo, PERFORMANCE_INFORMATION},
	SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
};

use super::{Memory, Part};

pub fn memory() -> Result<Memory, String> {
	let mut status = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
	// SAFETY: the structure is ours, and tells its size.
	if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
		return Err(format!("GlobalMemoryStatusEx: {}", io::Error::last_os_error()));
	}
	let mut performance = PERFORMANCE_INFORMATION { cb: size_of::<PERFORMANCE_INFORMATION>() as u32, ..Default::default() };
	// SAFETY: as above.
	if unsafe { GetPerformanceInfo(&mut performance, performance.cb) } == 0 {
		return Err(format!("GetPerformanceInfo: {}", io::Error::last_os_error()));
	}
	let pages = |count: usize| count as u64 * performance.PageSize as u64;

	let (total, available) = (status.ullTotalPhys, status.ullAvailPhys);
	// What is cached can be reclaimed, so it is part of what is available.
	let cached = pages(performance.SystemCache).min(available);
	let free = available - cached;
	// The page file is counted together with the memory.
	let swap_total = status.ullTotalPageFile.saturating_sub(total);
	let swap_free = status.ullAvailPageFile.saturating_sub(available).min(swap_total);
	Ok(Memory {
		total,
		free,
		available,
		cached,
		swap: Part::new(swap_total, swap_free),
		low: Part::new(total, free),
		commit_limit: pages(performance.CommitLimit),
		committed: pages(performance.CommitTotal),
		..Default::default()
	})
}
