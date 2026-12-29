//! What a command has around it: the standard streams, the environment, the current
//! directory, and the way in which it reports that something went wrong.

use std::{
	collections::HashMap,
	env,
	fmt::Display,
	fs,
	io::{self, IsTerminal, Read, Seek, Write},
	path::{Path, PathBuf},
};

#[derive(Clone)]
pub enum OutputStream {
	Stdout,
	Stderr,
}

impl OutputStream {
	pub fn is_terminal(&self) -> bool {
		match self {
			Self::Stdout => io::stdout().is_terminal(),
			Self::Stderr => io::stderr().is_terminal(),
		}
	}

	/// Writes all of it, at once.
	pub fn print(&mut self, bytes: impl AsRef<[u8]>) -> Result<(), Refusal> {
		let written = self.write_all(bytes.as_ref()).and_then(|()| self.flush());
		written.map_err(|error| format!("write error: {}", strerror(&error)).into())
	}
}

/// Why a command does nothing, or no more.
pub struct Refusal {
	pub message: String,
	/// Whether to point to `--help`.
	pub hint: bool,
}

impl Refusal {
	/// It was called in a way that `--help` explains.
	pub fn usage(message: impl Into<String>) -> Self {
		Self { message: message.into(), hint: true }
	}
}

impl From<String> for Refusal {
	fn from(message: String) -> Self {
		Self { message, hint: false }
	}
}

/// What a shell reports for a program that SIGPIPE ended.
#[cfg(windows)]
const ENDED_BY_CLOSED_PIPE: i32 = 128 + 13;

/// Ends the program quietly when nobody reads its output any more, as in
/// `zcat x.gz | head`. Elsewhere a signal does that; Windows only fails the write.
fn unless_closed<T>(result: io::Result<T>) -> io::Result<T> {
	#[cfg(windows)]
	if let Err(error) = &result {
		use windows_sys::Win32::Foundation::{ERROR_BROKEN_PIPE, ERROR_NO_DATA};
		let code = error.raw_os_error().unwrap_or_default().cast_unsigned();
		if matches!(code, ERROR_BROKEN_PIPE | ERROR_NO_DATA) {
			std::process::exit(ENDED_BY_CLOSED_PIPE);
		}
	}
	result
}

/// Metadata of a pipe looks like that of a file from 1601.
#[cfg(windows)]
fn is_on_disk(file: &fs::File) -> bool {
	use std::os::windows::io::AsRawHandle;
	use windows_sys::Win32::Storage::FileSystem::{FILE_TYPE_DISK, GetFileType};
	// SAFETY: the handle is open as long as `file` is.
	unsafe { GetFileType(file.as_raw_handle()) == FILE_TYPE_DISK }
}

/// An error in the words it has on Linux, whatever the system and its language.
pub fn strerror(error: &io::Error) -> String {
	use io::ErrorKind::*;
	let known = match error.kind() {
		NotFound => "No such file or directory",
		PermissionDenied => "Permission denied",
		AlreadyExists => "File exists",
		IsADirectory => "Is a directory",
		NotADirectory => "Not a directory",
		DirectoryNotEmpty => "Directory not empty",
		StorageFull => "No space left on device",
		ReadOnlyFilesystem => "Read-only file system",
		FileTooLarge => "File too large",
		InvalidFilename => "File name too long",
		BrokenPipe => "Broken pipe",
		_ => {
			let text = error.to_string();
			return text.split(" (os error").next().unwrap_or(&text).to_owned();
		},
	};
	known.to_owned()
}

impl Write for OutputStream {
	fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
		match self {
			Self::Stdout => unless_closed(io::stdout().write(buf)),
			Self::Stderr => io::stderr().write(buf),
		}
	}

	fn flush(&mut self) -> io::Result<()> {
		match self {
			Self::Stdout => unless_closed(io::stdout().flush()),
			Self::Stderr => io::stderr().flush(),
		}
	}
}

pub struct Host {
	pub stdin: Box<dyn Read>,
	pub stdout: OutputStream,
	pub stderr: OutputStream,
	name: String,
	cwd: PathBuf,
	env: HashMap<String, String>,
}

impl Host {
	/// Build a host wired to real process stdio, cwd, and environment.
	pub fn for_process(name: impl Into<String>) -> Self {
		Self {
			stdin: Box::new(io::stdin()),
			stdout: OutputStream::Stdout,
			stderr: OutputStream::Stderr,
			name: name.into(),
			cwd: env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
			env: env::vars_os().filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?))).collect(),
		}
	}

	pub fn resolve(&self, path: impl AsRef<Path>) -> PathBuf {
		let path = path.as_ref();
		if path.is_absolute() {
			path.to_path_buf()
		} else {
			self.cwd.join(path)
		}
	}

	pub fn var(&self, key: &str) -> Option<&str> {
		self.env.get(key).map(String::as_str)
	}

	pub fn stdin_is_terminal(&self) -> bool {
		io::stdin().is_terminal()
	}

	/// The file standard input was redirected from, if it is one.
	pub fn stdin_file(&self) -> Option<fs::Metadata> {
		#[cfg(unix)]
		let owned = std::os::fd::AsFd::as_fd(&io::stdin()).try_clone_to_owned();
		#[cfg(windows)]
		let owned = std::os::windows::io::AsHandle::as_handle(&io::stdin()).try_clone_to_owned();
		let file = fs::File::from(owned.ok()?);
		#[cfg(windows)]
		if !is_on_disk(&file) {
			return None;
		}
		file.metadata().ok().filter(fs::Metadata::is_file)
	}

	/// Goes to an offset of the file that standard input was redirected from. `false`
	/// if it is none. Nothing may have been read before.
	pub fn seek_stdin(&self, offset: u64) -> bool {
		#[cfg(unix)]
		let owned = std::os::fd::AsFd::as_fd(&io::stdin()).try_clone_to_owned();
		#[cfg(windows)]
		let owned = std::os::windows::io::AsHandle::as_handle(&io::stdin()).try_clone_to_owned();
		// Both handles share the position.
		self.stdin_file().is_some()
			&& owned.is_ok_and(|owned| fs::File::from(owned).seek(io::SeekFrom::Start(offset)).is_ok())
	}

	pub fn stdout_clone(&self) -> OutputStream {
		self.stdout.clone()
	}

	pub fn stderr_clone(&self) -> OutputStream {
		self.stderr.clone()
	}

	pub fn error(&mut self, msg: impl Display) {
		let _ = writeln!(self.stderr, "{}: {msg}", self.name);
	}

	/// The status to end with. Says why if the command was refused.
	pub fn conclude(&mut self, result: Result<i32, Refusal>) -> i32 {
		result.unwrap_or_else(|refusal| {
			self.error(refusal.message);
			if refusal.hint {
				let _ = writeln!(self.stderr, "Try '{} --help' for more information.", self.name);
			}
			1
		})
	}
}
