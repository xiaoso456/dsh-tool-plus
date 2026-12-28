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
	information(file).map_or(0, |information| u64::from(information.nNumberOfLinks).saturating_sub(1))
}

/// The volume a file is on and its number there, the same whatever name was used.
#[cfg(windows)]
pub fn identity(file: &File) -> Option<(u64, u64)> {
	let information = information(file)?;
	let number = u64::from(information.nFileIndexHigh) << 32 | u64::from(information.nFileIndexLow);
	Some((information.dwVolumeSerialNumber.into(), number))
}

#[cfg(windows)]
fn information(file: &File) -> Option<windows_sys::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
	use std::os::windows::io::AsRawHandle;
	use windows_sys::Win32::Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle};
	let mut information = BY_HANDLE_FILE_INFORMATION::default();
	// SAFETY: the handle is open as long as `file` is, and the structure is ours.
	let known = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut information) } != 0;
	known.then_some(information)
}
