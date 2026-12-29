//! Files, directories and links on the disk: making way for them, creating them, and
//! giving them what the archive knows about them.

use std::{
	fs::{self, File, OpenOptions},
	io,
	path::Path,
};

use filetime::FileTime;

use super::{
	archive::{Header, Host},
	attributes::Attributes,
	console::{Code, Console, column, shown},
	fields::Stamps,
	options::{Existing, Extraction},
	place,
};
use crate::host::strerror;

/// What the archive knows about a file besides its data.
#[derive(Clone, Copy)]
#[cfg_attr(windows, expect(dead_code, reason = "files have no such owner and permissions there"))]
pub struct Traits {
	pub attributes: Attributes,
	pub host: Host,
	accessed: Option<FileTime>,
	modified: Option<FileTime>,
	owner: Option<(u64, u64)>,
}

impl Traits {
	pub fn new(attributes: Attributes, host: Host, header: &Header) -> Self {
		let stamps = Stamps::read(&header.extra, false, header.time);
		let modified = stamps.modified.or_else(|| header.time.seconds());
		let time = |seconds: Option<i64>| seconds.map(|seconds| FileTime::from_unix_time(seconds, 0));
		Self { attributes, host, accessed: time(stamps.accessed.or(modified)), modified: time(modified), owner: stamps.owner }
	}
}

/// The permissions that nobody gets by default.
#[cfg(unix)]
pub fn default_mask() -> u32 {
	// SAFETY: it always works. The mask can only be read by setting it, and nothing else
	// runs at the same time.
	let mask = unsafe {
		let mask = libc::umask(0);
		libc::umask(mask);
		mask
	};
	#[allow(clippy::useless_conversion, reason = "it has 16 bits on some systems")]
	mask.into()
}

#[cfg(windows)]
pub fn default_mask() -> u32 {
	0
}

#[cfg(unix)]
fn own(owner: (u64, u64), change: impl Fn(Option<u32>, Option<u32>) -> io::Result<()>) -> io::Result<()> {
	match (u32::try_from(owner.0), u32::try_from(owner.1)) {
		(Ok(user), Ok(group)) => change(Some(user), Some(group)),
		// The system has no such numbers.
		_ => Ok(()),
	}
}

/// A file that is there already gets another name. Tells the user if it does not work.
fn back_up(path: &str, overwrite: bool, console: &mut Console) -> Result<(), Code> {
	const MOST: u32 = 99_999;
	let first = format!("{path}~");
	let backup = if overwrite {
		// Some systems do not rename over it.
		let _ = place::remove(&first);
		first
	} else {
		let numbered = (1..=MOST).map(|number| format!("{first}{number}"));
		std::iter::once(first.clone()).chain(numbered).find(|name| !Path::new(name).exists()).unwrap_or(first)
	};
	fs::rename(path, backup).map_err(|error| {
		console.tell(format!("error:  cannot rename old {}\n        {}\n", shown(path), strerror(&error)));
		Code::DiskFull
	})
}

/// Creates the file for a member, which nobody else can read until it is complete.
pub fn create(path: &str, how: &Extraction, existing: Existing, console: &mut Console) -> Result<File, Code> {
	if fs::symlink_metadata(path).is_ok() {
		if how.backup {
			back_up(path, existing == Existing::Replace, console)?;
		} else if let Err(error) = place::remove(path) {
			console.tell(format!("error:  cannot delete old {}\n        {}\n", shown(path), strerror(&error)));
			return Err(Code::DiskFull);
		}
	}
	let mut options = OpenOptions::new();
	// It fails if something came in between, such as a link to another place.
	options.write(true).create_new(true);
	#[cfg(unix)]
	std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
	options.open(path).map_err(|error| {
		console.tell(format!("error:  cannot create {}\n        {}\n", shown(path), strerror(&error)));
		Code::DiskFull
	})
}

/// Gives a complete file its owner, permissions and times.
pub fn finish(file: File, path: &str, traits: &Traits, how: &Extraction, quiet: bool, console: &mut Console) {
	#[cfg(unix)]
	{
		use std::os::unix::fs::{PermissionsExt, fchown};
		if let Some(owner) = traits.owner.filter(|_| how.owners)
			&& let Err(error) = own(owner, |user, group| fchown(&file, user, group))
		{
			let (user, group) = owner;
			let ids = format!("cannot set UID {user} and/or GID {group}");
			warn(&ids, path, &error, quiet, console);
		}
		if let Err(error) = file.set_permissions(fs::Permissions::from_mode(kept_mode(traits.attributes.mode, how))) {
			console.tell(format!("fchmod (file attributes) error: {}\n", strerror(&error)));
		}
	}
	if how.file_times
		&& let Err(error) = filetime::set_file_handle_times(&file, traits.accessed, traits.modified)
	{
		warn("cannot set modif./access times", path, &error, quiet, console);
	}
}

/// The line about the file is on the screen already, unless unzip is quiet.
fn warn(what: &str, path: &str, error: &io::Error, quiet: bool, console: &mut Console) {
	let reason = strerror(error);
	console.tell(if quiet {
		format!("warning:  {what} for {}\n          {reason}\n", shown(path))
	} else {
		format!(" (warning) {what}\n          {reason}")
	});
}

/// Only who asks for it gets files that run as somebody else.
#[cfg(unix)]
fn kept_mode(mode: u32, how: &Extraction) -> u32 {
	mode & if how.special_bits { 0o7777 } else { 0o777 }
}

/// A directory that gets its times and permissions when nothing more goes into it.
pub struct Directory {
	path: String,
	traits: Traits,
	#[cfg(unix)]
	mode: u32,
}

impl Directory {
	#[cfg(unix)]
	pub fn new(path: String, traits: Traits, how: &Extraction) -> Self {
		use std::os::unix::fs::PermissionsExt;
		const GROUP_BIT: u32 = 0o2000;
		let mut mode = kept_mode(traits.attributes.mode, how);
		if traits.host != Host::UNIX || !(how.owners || how.special_bits) {
			// What the directory above passes on stays.
			mode |= fs::metadata(&path).map_or(0, |data| data.permissions().mode() & GROUP_BIT);
		}
		// Files still have to go into it. If this fails, that will tell.
		let _ = fs::set_permissions(&path, fs::Permissions::from_mode(mode | 0o700));
		Self { path, traits, mode }
	}

	#[cfg(windows)]
	pub fn new(path: String, traits: Traits, _how: &Extraction) -> Self {
		Self { path, traits }
	}

	/// Tells whether all went well.
	fn finish(&self, how: &Extraction, console: &mut Console) -> bool {
		let mut fine = true;
		let mut fail = |what: &str, error: &io::Error| {
			fine = false;
			console.tell(format!("warning:  {what} for {}\n          {}\n", shown(&self.path), strerror(error)));
		};
		#[cfg(unix)]
		if let Some(owner) = self.traits.owner.filter(|_| how.owners)
			&& let Err(error) = own(owner, |user, group| std::os::unix::fs::chown(&self.path, user, group))
		{
			fail(&format!("cannot set UID {} and/or GID {}", owner.0, owner.1), &error);
		}
		if how.directory_times
			&& let (Some(accessed), Some(modified)) = (self.traits.accessed, self.traits.modified)
			&& let Err(error) = filetime::set_file_times(&self.path, accessed, modified)
		{
			fail("cannot set modif./access times", &error);
		}
		#[cfg(unix)]
		if let Err(error) = fs::set_permissions(&self.path, std::os::unix::fs::PermissionsExt::from_mode(self.mode)) {
			fail("cannot set permissions", &error);
		}
		if !fine {
			console.tell(format!("warning:  set times/attribs failed for {}\n", shown(&self.path)));
		}
		fine
	}
}

/// Finishes directories, those inside of others first.
pub fn finish_all(mut directories: Vec<Directory>, how: &Extraction, quiet: bool, console: &mut Console) -> Code {
	directories.sort_by(|one, other| other.path.cmp(&one.path));
	let failed = directories.iter().filter(|directory| !directory.finish(how, console)).count();
	if failed == 0 {
		return Code::Fine;
	}
	if !quiet {
		console.say(format!("     failed setting times/attribs for {failed} dir entries"));
	}
	Code::Warning
}

/// A symbolic link. A file holds its place until all else is done, so that nothing in
/// the archive can go through it.
pub struct Link {
	pub path: String,
	pub target: Vec<u8>,
	pub traits: Traits,
}

impl Link {
	/// Tells whether there is a link now.
	pub fn finish(&self, how: &Extraction, quiet: bool, console: &mut Console) -> bool {
		let holds = fs::symlink_metadata(&self.path).is_ok_and(|data| data.is_file() && data.len() == self.target.len() as u64);
		if !holds || fs::read(&self.path).ok().as_ref() != Some(&self.target) || self.target.contains(&0) {
			console.tell(format!(
				"warning:  deferred symlink ({}) failed:\n          invalid placeholder file\n",
				shown(&self.path)
			));
			return false;
		}
		if !quiet {
			console.say(format!("  {} -> {}\n", column(&self.path), shown(&String::from_utf8_lossy(&self.target))));
		}
		let result = place::remove(&self.path).and_then(|()| self.create());
		if let Err(error) = &result {
			console.tell(format!("symlink error: {}\n", strerror(error)));
			// Better a file that tells where the link should lead than nothing.
			let _ = fs::write(&self.path, &self.target);
			return false;
		}
		#[cfg(unix)]
		if let Some(owner) = self.traits.owner.filter(|_| how.owners)
			&& let Err(error) = own(owner, |user, group| std::os::unix::fs::lchown(&self.path, user, group))
		{
			warn(&format!("cannot set UID {} and/or GID {}", owner.0, owner.1), &self.path, &error, true, console);
		}
		#[cfg(windows)]
		let _ = (how, self.traits);
		true
	}

	#[cfg(unix)]
	fn create(&self) -> io::Result<()> {
		let target: &std::ffi::OsStr = std::os::unix::ffi::OsStrExt::from_bytes(&self.target);
		std::os::unix::fs::symlink(target, &self.path)
	}

	#[cfg(windows)]
	fn create(&self) -> io::Result<()> {
		use std::os::windows::fs::{symlink_dir, symlink_file};
		let target = str::from_utf8(&self.target).map_err(|_| io::ErrorKind::InvalidFilename)?;
		let leads_to = Path::new(&self.path).parent().unwrap_or(Path::new("")).join(target);
		let target = target.replace('/', "\\");
		// Windows wants to know in advance.
		if leads_to.is_dir() { symlink_dir(target, &self.path) } else { symlink_file(target, &self.path) }
	}
}
