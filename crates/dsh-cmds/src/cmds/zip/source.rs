//! What an entry is made of: a file, a directory, a link, or standard input.

use std::{
	fs::{self, Metadata},
	io,
	path::{Path, PathBuf},
	time::SystemTime,
};

use super::moment::Moment;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
	Stdin,
	File,
	Fifo,
	Directory,
	Link,
	/// A device or a socket.
	Special,
}

#[derive(Clone)]
pub struct Source {
	pub path: PathBuf,
	pub kind: Kind,
	pub changed: Moment,
	metadata: Option<Metadata>,
}

fn kind_of(metadata: &Metadata) -> Kind {
	#[cfg(unix)]
	{
		use std::os::unix::fs::FileTypeExt;
		if metadata.file_type().is_fifo() {
			return Kind::Fifo;
		}
	}
	if metadata.is_dir() {
		Kind::Directory
	} else if metadata.is_symlink() {
		Kind::Link
	} else if metadata.is_file() {
		Kind::File
	} else {
		Kind::Special
	}
}

impl Source {
	pub fn stdin() -> Self {
		Self { path: PathBuf::from("-"), kind: Kind::Stdin, changed: SystemTime::now().into(), metadata: None }
	}

	/// What a path leads to, or the link itself if links are kept.
	pub fn find(path: &Path, keep_links: bool) -> io::Result<Self> {
		let metadata = if keep_links { fs::symlink_metadata(path) } else { fs::metadata(path) }?;
		let changed = metadata.modified().map_or(Moment::from_seconds(0), Moment::from);
		Ok(Self { path: path.to_owned(), kind: kind_of(&metadata), changed, metadata: Some(metadata) })
	}

	/// How much there is to read, if that is known.
	pub fn size(&self) -> Option<u64> {
		match self.kind {
			Kind::File | Kind::Link => self.metadata.as_ref().map(Metadata::len),
			Kind::Directory => Some(0),
			Kind::Stdin | Kind::Fifo | Kind::Special => None,
		}
	}

	/// Type and permissions as on Unix.
	pub fn mode(&self) -> u32 {
		const FILE: u32 = 0o100_000;
		const DIRECTORY: u32 = 0o040_000;
		const LINK: u32 = 0o120_000;
		let Some(metadata) = &self.metadata else {
			return FILE | 0o600;
		};
		#[cfg(unix)]
		{
			use std::os::unix::fs::PermissionsExt;
			let permissions = metadata.permissions().mode() & 0o7777;
			match self.kind {
				Kind::Directory => DIRECTORY | permissions,
				Kind::Link => LINK | permissions,
				_ => FILE | permissions,
			}
		}
		#[cfg(not(unix))]
		match self.kind {
			Kind::Directory => DIRECTORY | 0o755,
			Kind::Link => LINK | 0o777,
			_ if metadata.permissions().readonly() => FILE | 0o444,
			_ => FILE | 0o644,
		}
	}

	/// Attributes as on DOS.
	pub fn attributes(&self) -> u32 {
		#[cfg(windows)]
		if let Some(metadata) = &self.metadata {
			use std::os::windows::fs::MetadataExt;
			return metadata.file_attributes() & 0x3f;
		}
		if self.kind == Kind::Directory { 0x10 } else { 0 }
	}

	/// Who it belongs to.
	#[cfg(unix)]
	pub fn owner(&self) -> Option<(u32, u32)> {
		use std::os::unix::fs::MetadataExt;
		self.metadata.as_ref().map(|metadata| (metadata.uid(), metadata.gid()))
	}

	pub fn read_at(&self) -> Option<i64> {
		self.metadata.as_ref()?.accessed().ok().map(|time| Moment::from(time).seconds)
	}

	#[cfg(windows)]
	pub fn has_archive_bit(&self) -> bool {
		self.attributes() & 0x20 != 0
	}

	#[cfg(windows)]
	pub fn clear_archive_bit(&self) -> bool {
		use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
		use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_ARCHIVE, SetFileAttributesW};
		let Some(metadata) = &self.metadata else {
			return true;
		};
		let path: Vec<u16> = self.path.as_os_str().encode_wide().chain([0]).collect();
		// SAFETY: the path ends in a zero.
		unsafe { SetFileAttributesW(path.as_ptr(), metadata.file_attributes() & !FILE_ATTRIBUTE_ARCHIVE) != 0 }
	}
}
