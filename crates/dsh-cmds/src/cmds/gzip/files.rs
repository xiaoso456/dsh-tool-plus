//! Reading an input file, and putting the output in its place.

use std::{
	ffi::OsString,
	fs::{self, File, Metadata},
	io,
	path::{Path, PathBuf},
};

use filetime::FileTime;
use tempfile::NamedTempFile;

/// Whether another name leads to the same file, which would keep the old contents.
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

/// A file being written next to where it will be, so that nobody ever sees half of it.
pub struct Draft(NamedTempFile);

impl Draft {
	pub fn beside(target: &Path) -> io::Result<Self> {
		let directory = target.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
		tempfile::Builder::new().prefix(".gzip-").tempfile_in(directory).map(Self).map_err(|error| {
			// The crate adds the random name, which tells nobody anything.
			io::Error::from(error.kind())
		})
	}

	pub fn file(&mut self) -> &mut File {
		self.0.as_file_mut()
	}

	/// Gives it time, owner and permissions of the input, and its name.
	pub fn publish(self, target: &Path, like: &Metadata, time: Option<u32>, replace: bool, synchronous: bool) -> io::Result<()> {
		let modified = time.map_or_else(|| FileTime::from_last_modification_time(like), |time| FileTime::from_unix_time(time.into(), 0));
		filetime::set_file_handle_times(self.0.as_file(), Some(FileTime::from_last_access_time(like)), Some(modified))?;
		#[cfg(unix)]
		{
			use std::os::unix::fs::{MetadataExt, fchown};
			// Only root may do it for the files of others.
			let _ = fchown(self.0.as_file(), Some(like.uid()), Some(like.gid()));
			self.0.as_file().set_permissions(like.permissions())?;
		}
		if synchronous {
			self.0.as_file().sync_all()?;
		}
		if replace {
			self.0.persist(target)
		} else {
			self.0.persist_noclobber(target)
		}
		.map_err(|error| error.error)?;
		#[cfg(windows)]
		if like.permissions().readonly() {
			fs::set_permissions(target, like.permissions())?;
		}
		#[cfg(unix)]
		if synchronous && let Some(directory) = target.parent() {
			let directory = if directory.as_os_str().is_empty() { Path::new(".") } else { directory };
			File::open(directory)?.sync_all()?;
		}
		Ok(())
	}
}

/// The paths in a directory, with `/` on every system, in an order that does not
/// change between runs.
pub fn entries(directory: &Path) -> io::Result<Vec<PathBuf>> {
	let mut names = fs::read_dir(directory)?.map(|entry| Ok(entry?.file_name())).collect::<io::Result<Vec<_>>>()?;
	names.sort();
	let mut start = OsString::from(directory);
	if !directory.as_os_str().as_encoded_bytes().ends_with(b"/") {
		start.push("/");
	}
	let path = |name: OsString| {
		let mut path = start.clone();
		path.push(name);
		path.into()
	};
	Ok(names.into_iter().map(path).collect())
}
