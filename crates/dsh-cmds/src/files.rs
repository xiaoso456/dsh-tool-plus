//! What the standard library does not tell about files.

use std::fs::{File, Metadata};

/// How many other names lead to the same file, and would keep the old contents
/// if it were replaced.
#[cfg(unix)]
pub fn other_links(_file: &File, metadata: &Metadata) -> u64 {
	use std::os::unix::fs::MetadataExt;
	metadata.nlink().saturating_sub(1)
}

#[cfg(windows)]
pub fn other_links(file: &File, _metadata: &Metadata) -> u64 {
	use std::os::windows::io::AsRawHandle;
	use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
	let mut information = BY_HANDLE_FILE_INFORMATION::default();
	// SAFETY: the handle is open as long as `file` is, and the structure is ours.
	let known = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } != 0;
	if known { u64::from(information.nNumberOfLinks).saturating_sub(1) } else { 0 }
}
