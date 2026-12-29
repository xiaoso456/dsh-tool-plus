//! From macOS, which does not tell how much is shared, buffered or promised.

use std::{
	ffi::{c_char, c_int, c_uint, c_void},
	io, ptr,
};

use super::{Memory, Part};

const HOST_VM_INFO64: c_int = 4;
const KERN_SUCCESS: c_int = 0;

#[repr(C, align(8))]
#[derive(Default)]
struct VmStatistics64 {
	free_count: u32,
	active_count: u32,
	inactive_count: u32,
	wire_count: u32,
	zero_fill_count: u64,
	reactivations: u64,
	pageins: u64,
	pageouts: u64,
	faults: u64,
	cow_faults: u64,
	lookups: u64,
	hits: u64,
	purges: u64,
	purgeable_count: u32,
	speculative_count: u32,
	decompressions: u64,
	compressions: u64,
	swapins: u64,
	swapouts: u64,
	compressor_page_count: u32,
	throttled_count: u32,
	external_page_count: u32,
	internal_page_count: u32,
	total_uncompressed_pages_in_compressor: u64,
}

#[repr(C)]
#[derive(Default)]
struct XswUsage {
	xsu_total: u64,
	xsu_avail: u64,
	xsu_used: u64,
	xsu_pagesize: u32,
	xsu_encrypted: c_int,
}

unsafe extern "C" {
	fn mach_host_self() -> c_uint;
	fn host_page_size(host: c_uint, out_page_size: *mut usize) -> c_int;
	fn host_statistics64(
		host_priv: c_uint,
		flavor: c_int,
		host_info_out: *mut c_int,
		host_info_out_cnt: *mut c_uint,
	) -> c_int;
	fn sysctlbyname(
		name: *const c_char,
		oldp: *mut c_void,
		oldlenp: *mut usize,
		newp: *const c_void,
		newlen: usize,
	) -> c_int;
}

pub fn memory() -> Result<Memory, String> {
	let mut total: u64 = 0;
	let mut total_len = size_of::<u64>();
	let rc = unsafe {
		sysctlbyname(
			c"hw.memsize".as_ptr(),
			(&raw mut total).cast::<c_void>(),
			&raw mut total_len,
			ptr::null(),
			0,
		)
	};
	if rc != 0 || total == 0 {
		return Err(format!("sysctlbyname(hw.memsize) failed: {}", io::Error::last_os_error()));
	}

	let host = unsafe { mach_host_self() };
	let mut page_size: usize = 0;
	let kr = unsafe { host_page_size(host, &raw mut page_size) };
	if kr != KERN_SUCCESS || page_size == 0 {
		return Err(format!("host_page_size failed: kern_return_t={kr}"));
	}

	let mut vm = VmStatistics64::default();
	let mut count = (size_of::<VmStatistics64>() / size_of::<c_int>()) as c_uint;
	let kr = unsafe {
		host_statistics64(
			host,
			HOST_VM_INFO64,
			(&raw mut vm).cast::<c_int>(),
			&raw mut count,
		)
	};
	if kr != KERN_SUCCESS {
		return Err(format!("host_statistics64(HOST_VM_INFO64) failed: kern_return_t={kr}"));
	}

	let mut swap = XswUsage::default();
	let mut swap_len = size_of::<XswUsage>();
	let swap_rc = unsafe {
		sysctlbyname(
			c"vm.swapusage".as_ptr(),
			(&raw mut swap).cast::<c_void>(),
			&raw mut swap_len,
			ptr::null(),
			0,
		)
	};

	let page = page_size as u64;
	let free = (vm.free_count as u64).saturating_mul(page).min(total);
	let cached = (vm.external_page_count as u64)
		.saturating_add(vm.purgeable_count as u64)
		.saturating_mul(page)
		.min(total.saturating_sub(free));
	let available = free.saturating_add(cached).min(total);
	let swap = if swap_rc == 0 { Part::new(swap.xsu_total, swap.xsu_avail.min(swap.xsu_total)) } else { Part::default() };
	Ok(Memory { total, free, available, cached, swap, low: Part::new(total, free), ..Default::default() })
}
