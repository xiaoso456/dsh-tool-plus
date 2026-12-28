//! Which file belongs to which: `a` and `a.gz`, `b.tgz` and `b.tar`.

use std::{
	ffi::OsString,
	path::{Path, PathBuf},
};

pub const DEFAULT_SUFFIX: &str = ".gz";
const KNOWN_SUFFIXES: [&str; 7] = [".gz", ".z", ".taz", ".tgz", "-gz", "-z", "_z"];
/// What to try when a name to decompress does not exist as given.
const GUESSED_SUFFIXES: [&str; 4] = [".gz", ".z", "-z", ".Z"];

pub fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
	let mut name = OsString::from(path);
	name.push(suffix);
	name.into()
}

/// The suffix of a compressed file as it is written in the name, whatever its case.
pub fn compressed_suffix<'a>(path: &'a Path, own: Option<&str>) -> Option<&'a str> {
	let name = path.file_name()?.to_str()?;
	own.into_iter().chain(KNOWN_SUFFIXES).find_map(|suffix| {
		let start = name.len().checked_sub(suffix.len()).filter(|start| *start > 0)?;
		name.get(start..).filter(|end| end.eq_ignore_ascii_case(suffix))
	})
}

/// Where the contents of a compressed file go; `None` without a known suffix.
pub fn decompressed(path: &Path, own: Option<&str>) -> Option<PathBuf> {
	let suffix = compressed_suffix(path, own)?;
	let name = path.file_name()?.to_str()?;
	let mut stem = name[..name.len() - suffix.len()].to_owned();
	if own != Some(suffix) && matches!(suffix.to_ascii_lowercase().as_str(), ".tgz" | ".taz") {
		stem.push_str(".tar");
	}
	Some(path.with_file_name(stem))
}

/// The names a file to decompress may have, the likeliest first.
pub fn candidates(path: &Path, own: Option<&str>) -> Vec<PathBuf> {
	let mut names = vec![path.to_path_buf()];
	if compressed_suffix(path, own).is_none() {
		names.extend(own.into_iter().chain(GUESSED_SUFFIXES).map(|suffix| with_suffix(path, suffix)));
	}
	names
}

/// The name stored in a file, without the directories somebody may have put there.
pub fn stored(bytes: &[u8]) -> Option<OsString> {
	let base = bytes.rsplit(|b| *b == b'/' || cfg!(windows) && matches!(b, b'\\' | b':')).next()?;
	if matches!(base, b"" | b"." | b"..") {
		return None;
	}
	#[cfg(unix)]
	{
		use std::os::unix::ffi::OsStringExt;
		Some(OsString::from_vec(base.to_vec()))
	}
	// The format asks for Latin-1. Everybody writes what the file system has.
	#[cfg(not(unix))]
	Some(std::str::from_utf8(base).map_or_else(|_| base.iter().map(|b| char::from(*b)).collect::<String>(), str::to_owned).into())
}
