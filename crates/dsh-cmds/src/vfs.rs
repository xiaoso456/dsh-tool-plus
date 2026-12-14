//! Minimal blocking filesystem adapter used by the extracted `zip` utility.
//!
//! Replaces `pi_vfs` with thin wrappers over `std::fs`, `filetime`, and
//! `tempfile` so `dsh-cmds` has zero dependency on `oh-my-pi` crates.

use std::{
	fs,
	io,
	path::{Path, PathBuf},
	time::SystemTime,
};

pub use std::fs::{File, OpenOptions};

/// Cross-platform permissions wrapper exposing Unix `.mode()` when available.
#[derive(Clone, Debug)]
pub struct Permissions(fs::Permissions);

impl Permissions {
	pub fn readonly(&self) -> bool {
		self.0.readonly()
	}

	#[cfg(unix)]
	pub fn mode(&self) -> u32 {
		use std::os::unix::fs::PermissionsExt;
		self.0.mode()
	}

	#[cfg(not(unix))]
	pub fn mode(&self) -> u32 {
		if self.0.readonly() { 0o444 } else { 0o644 }
	}
}

/// Cross-platform metadata wrapper exposing `.file_attributes()` and `.permissions().mode()`.
#[derive(Clone, Debug)]
pub struct Metadata(fs::Metadata);

impl Metadata {
	pub fn file_type(&self) -> fs::FileType {
		self.0.file_type()
	}

	pub fn is_dir(&self) -> bool {
		self.0.is_dir()
	}

	pub fn is_file(&self) -> bool {
		self.0.is_file()
	}

	pub fn len(&self) -> u64 {
		self.0.len()
	}

	pub fn modified(&self) -> io::Result<SystemTime> {
		self.0.modified()
	}

	pub fn permissions(&self) -> Permissions {
		Permissions(self.0.permissions())
	}

	#[cfg(windows)]
	pub fn file_attributes(&self) -> Option<u32> {
		use std::os::windows::fs::MetadataExt;
		Some(self.0.file_attributes())
	}

	#[cfg(not(windows))]
	pub fn file_attributes(&self) -> Option<u32> {
		None
	}
}

/// Timestamp wrapper matching the `pi_vfs::FileTime` surface used by `zipcmd`.
#[derive(Clone, Copy, Debug)]
pub struct FileTime(filetime::FileTime);

impl From<SystemTime> for FileTime {
	fn from(time: SystemTime) -> Self {
		Self(filetime::FileTime::from_system_time(time))
	}
}

/// Builder for temporary file creation in a target directory.
#[derive(Clone, Debug, Default)]
pub struct TempOptions<'a> {
	prefix: &'a str,
	suffix: &'a str,
}

impl<'a> TempOptions<'a> {
	pub fn new() -> Self {
		Self::default()
	}

	pub fn prefix(mut self, prefix: &'a str) -> Self {
		self.prefix = prefix;
		self
	}

	pub fn suffix(mut self, suffix: &'a str) -> Self {
		self.suffix = suffix;
		self
	}
}

/// Zero-state blocking filesystem facade backed directly by `std::fs`.
#[derive(Clone, Copy, Debug, Default)]
pub struct BlockingFs;

impl BlockingFs {
	pub fn open(&self, path: impl AsRef<Path>) -> io::Result<File> {
		File::open(path)
	}

	pub fn create(&self, path: impl AsRef<Path>) -> io::Result<File> {
		File::create(path)
	}

	pub fn open_with(&self, path: impl AsRef<Path>, options: &OpenOptions) -> io::Result<File> {
		options.open(path)
	}

	pub fn metadata(&self, path: impl AsRef<Path>) -> io::Result<Metadata> {
		fs::metadata(path).map(Metadata)
	}

	pub fn symlink_metadata(&self, path: impl AsRef<Path>) -> io::Result<Metadata> {
		fs::symlink_metadata(path).map(Metadata)
	}

	pub fn read_dir(&self, path: impl AsRef<Path>) -> io::Result<fs::ReadDir> {
		fs::read_dir(path)
	}

	pub fn read_link(&self, path: impl AsRef<Path>) -> io::Result<PathBuf> {
		fs::read_link(path)
	}

	pub fn remove_file(&self, path: impl AsRef<Path>) -> io::Result<()> {
		fs::remove_file(path)
	}

	pub fn rename(&self, from: impl AsRef<Path>, to: impl AsRef<Path>) -> io::Result<()> {
		fs::rename(from, to)
	}

	pub fn set_times(
		&self,
		path: &Path,
		atime: FileTime,
		mtime: FileTime,
		follow_symlinks: bool,
	) -> io::Result<()> {
		if follow_symlinks {
			filetime::set_file_times(path, atime.0, mtime.0)
		} else {
			filetime::set_symlink_file_times(path, atime.0, mtime.0)
		}
	}

	pub fn create_temp(&self, dir: &Path, options: &TempOptions<'_>) -> io::Result<(PathBuf, File)> {
		let named = tempfile::Builder::new()
			.prefix(options.prefix)
			.suffix(options.suffix)
			.tempfile_in(dir)?;
		let (file, path) = named.keep().map_err(|err| err.error)?;
		Ok((path, file))
	}
}
