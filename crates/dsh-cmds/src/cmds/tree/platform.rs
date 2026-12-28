//! What only one system or the other can tell about files.

use std::{
	ffi::OsString,
	fs::{self, FileType, Metadata},
	path::{Path, PathBuf},
};

use jiff::Timestamp;

use super::entry::{Kind, Stat};

#[cfg(unix)]
pub use unix::*;
#[cfg(windows)]
pub use windows::*;

/// What tells a directory from all others, whichever way leads to it.
pub type Identity = (u64, u64);

pub fn kind(file_type: FileType) -> Kind {
	if file_type.is_dir() {
		Kind::Directory
	} else if file_type.is_symlink() {
		Kind::Link
	} else {
		other_kind(file_type)
	}
}

#[cfg(unix)]
mod unix {
	use std::{
		ffi::{CStr, CString},
		os::unix::fs::{FileTypeExt, MetadataExt},
	};

	use super::*;

	pub fn other_kind(file_type: FileType) -> Kind {
		if file_type.is_fifo() {
			Kind::Fifo
		} else if file_type.is_socket() {
			Kind::Socket
		} else if file_type.is_block_device() {
			Kind::Block
		} else if file_type.is_char_device() {
			Kind::Character
		} else {
			Kind::File
		}
	}

	pub fn shown_target(target: PathBuf) -> OsString {
		target.into_os_string()
	}

	pub fn mode(_path: &Path, metadata: &Metadata) -> u32 {
		metadata.mode() & 0o7777
	}

	/// The permissions of what a link leads to.
	pub fn target_mode(_link: &Path, target: &Metadata) -> u32 {
		target.mode() & 0o7777
	}

	pub fn stat(_path: &Path, metadata: &Metadata, _with_identity: bool) -> Stat {
		let time = |seconds, nanoseconds: i64| Timestamp::new(seconds, nanoseconds as i32).unwrap_or_default();
		Stat {
			inode: metadata.ino(),
			device: metadata.dev(),
			user: metadata.uid(),
			group: metadata.gid(),
			size: metadata.len(),
			modified: time(metadata.mtime(), metadata.mtime_nsec()),
			changed: time(metadata.ctime(), metadata.ctime_nsec()),
		}
	}

	pub fn identity(path: &Path) -> Option<Identity> {
		fs::metadata(path).ok().map(|metadata| (metadata.dev(), metadata.ino()))
	}

	pub fn user_name(id: u32) -> Option<String> {
		// SAFETY: nothing else in this program asks for users, so the answer
		// stays valid until it has been copied.
		unsafe {
			let user = libc::getpwuid(id);
			(!user.is_null()).then(|| CStr::from_ptr((*user).pw_name).to_string_lossy().into_owned())
		}
	}

	pub fn group_name(id: u32) -> Option<String> {
		// SAFETY: as in `user_name`.
		unsafe {
			let group = libc::getgrgid(id);
			(!group.is_null()).then(|| CStr::from_ptr((*group).gr_name).to_string_lossy().into_owned())
		}
	}

	pub fn host_name() -> Option<String> {
		let mut name = vec![0_u8; 256];
		// SAFETY: the buffer is ours; its last byte is not offered and ends the name.
		let known = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len() - 1) } == 0;
		let name = CString::from_vec_with_nul(name.split_inclusive(|byte| *byte == 0).next()?.to_vec()).ok()?;
		known.then(|| name.to_string_lossy().into_owned())
	}
}

#[cfg(windows)]
mod windows {
	use std::os::windows::fs::OpenOptionsExt;

	use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};

	use super::*;
	use crate::files;

	/// What can be run by its name alone.
	const PROGRAMS: [&str; 4] = ["exe", "com", "bat", "cmd"];

	pub fn other_kind(_file_type: FileType) -> Kind {
		Kind::File
	}

	/// A target as it is usually written. Junctions store theirs with a prefix.
	pub fn shown_target(target: PathBuf) -> OsString {
		let Some(text) = target.to_str() else { return target.into_os_string() };
		let plain = text.strip_prefix(r"\\?\").or_else(|| text.strip_prefix(r"\??\")).unwrap_or(text);
		plain.into()
	}

	/// The permissions that the attributes amount to.
	pub fn mode(path: &Path, metadata: &Metadata) -> u32 {
		let extension = path.extension().unwrap_or_default();
		let runs = metadata.is_dir() || PROGRAMS.iter().any(|program| extension.eq_ignore_ascii_case(program));
		let writable = metadata.is_dir() || !metadata.permissions().readonly();
		match (metadata.is_symlink(), runs, writable) {
			(true, ..) => 0o777,
			(_, true, true) => 0o755,
			(_, true, false) => 0o555,
			(_, false, true) => 0o644,
			(_, false, false) => 0o444,
		}
	}

	/// The permissions of what a link leads to. Its own name says what that is.
	pub fn target_mode(link: &Path, target: &Metadata) -> u32 {
		mode(&fs::canonicalize(link).unwrap_or_default(), target)
	}

	pub fn stat(path: &Path, metadata: &Metadata, with_identity: bool) -> Stat {
		let modified = metadata.modified().ok().and_then(|time| Timestamp::try_from(time).ok()).unwrap_or_default();
		let (device, inode) = if with_identity { open(path, true).unwrap_or_default() } else { (0, 0) };
		// The time of the last change of any kind is not among what a listing gives.
		Stat { inode, device, user: 0, group: 0, size: metadata.len(), modified, changed: modified }
	}

	pub fn identity(path: &Path) -> Option<Identity> {
		open(path, false)
	}

	fn open(path: &Path, the_link_itself: bool) -> Option<Identity> {
		let link = if the_link_itself { FILE_FLAG_OPEN_REPARSE_POINT } else { 0 };
		let file = fs::OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS | link).open(path);
		files::identity(&file.ok()?)
	}

	pub fn user_name(_id: u32) -> Option<String> {
		None
	}

	pub fn group_name(_id: u32) -> Option<String> {
		None
	}

	pub fn host_name() -> Option<String> {
		std::env::var("COMPUTERNAME").ok()
	}
}
