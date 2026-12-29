//! What the system says about its memory, in bytes.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(any(windows, target_os = "macos")))]
mod proc;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "macos")]
use macos as system;
#[cfg(not(any(windows, target_os = "macos")))]
use proc as system;
#[cfg(windows)]
use windows as system;

#[derive(Default)]
pub struct Memory {
	pub total: u64,
	pub free: u64,
	/// What programs can still get, also from the caches.
	pub available: u64,
	pub shared: u64,
	pub buffers: u64,
	pub cached: u64,
	pub swap: Part,
	pub low: Part,
	pub high: Part,
	pub commit_limit: u64,
	pub committed: u64,
}

#[derive(Default)]
pub struct Part {
	pub total: u64,
	pub used: u64,
	pub free: u64,
}

impl Part {
	fn new(total: u64, free: u64) -> Self {
		Self { total, used: total.saturating_sub(free), free }
	}
}

impl Memory {
	pub fn now() -> Result<Self, String> {
		system::memory()
	}

	pub fn used(&self) -> u64 {
		self.total.saturating_sub(self.available)
	}
}
