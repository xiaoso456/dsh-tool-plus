//! Execution host abstraction for standalone multi-call utilities.
//!
//! Preserves the `Host` / `Utility` / `matches_parser!` contract used by all
//! extracted command modules, backed directly by standard process stdio,
//! environment variables, current directory, and `BlockingFs`.

use std::{
	collections::HashMap,
	env,
	ffi::OsString,
	fmt::Display,
	fs,
	io::{self, IsTerminal, Read, Write},
	path::{Path, PathBuf},
	process::{Command, ExitStatus, Stdio},
	sync::{Arc, Mutex},
};

use crate::vfs::BlockingFs;

/// Shared writer handle that supports `clone()` and `Write` for both real
/// stdio and in-memory test capture buffers.
#[derive(Clone)]
pub enum OutputStream {
	Stdout,
	Stderr,
	Buffer(Arc<Mutex<Vec<u8>>>),
}

impl OutputStream {
	pub fn is_terminal(&self) -> bool {
		match self {
			Self::Stdout => io::stdout().is_terminal(),
			Self::Stderr => io::stderr().is_terminal(),
			Self::Buffer(_) => false,
		}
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
		_ => return error.to_string(),
	};
	known.to_owned()
}

impl Write for OutputStream {
	fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
		match self {
			Self::Stdout => unless_closed(io::stdout().write(buf)),
			Self::Stderr => io::stderr().write(buf),
			Self::Buffer(inner) => inner.lock().unwrap().write(buf),
		}
	}

	fn flush(&mut self) -> io::Result<()> {
		match self {
			Self::Stdout => unless_closed(io::stdout().flush()),
			Self::Stderr => io::stderr().flush(),
			Self::Buffer(inner) => inner.lock().unwrap().flush(),
		}
	}
}

/// External subcommand invocation request (used by `zip -T` to invoke `unzip -t`).
pub struct ShellCommand {
	pub argv: Vec<OsString>,
}

impl ShellCommand {
	pub fn new(argv: Vec<OsString>) -> Self {
		Self { argv }
	}
}

/// Process/test execution environment passed to every `Utility::run`.
pub struct Host {
	pub stdin: Box<dyn Read>,
	pub stdout: OutputStream,
	pub stderr: OutputStream,
	name: String,
	cwd: PathBuf,
	env: HashMap<String, String>,
	fs: BlockingFs,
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
			env: env::vars().collect(),
			fs: BlockingFs,
		}
	}

	pub fn cwd(&self) -> &Path {
		&self.cwd
	}

	pub fn fs(&self) -> &BlockingFs {
		&self.fs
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

	pub fn stdout_clone(&self) -> OutputStream {
		self.stdout.clone()
	}

	pub fn stderr_clone(&self) -> OutputStream {
		self.stderr.clone()
	}

	pub fn stdout_writer(&mut self) -> &mut OutputStream {
		&mut self.stdout
	}

	pub fn error(&mut self, msg: impl Display, _code: i32) {
		let _ = writeln!(self.stderr, "{}: {msg}", self.name);
	}

	pub fn run_command(&mut self, cmd: ShellCommand) -> io::Result<ExitStatus> {
		let Some((program, args)) = cmd.argv.split_first() else {
			return Err(io::Error::new(io::ErrorKind::InvalidInput, "empty command"));
		};
		let mut proc = Command::new(program);
		proc.args(args)
			.current_dir(&self.cwd)
			.stdin(Stdio::null())
			.stdout(Stdio::inherit())
			.stderr(Stdio::inherit());
		proc.status()
	}
}

/// Core trait implemented by each extracted shell utility.
pub trait Utility: clap::CommandFactory + Sized {
	const NAME: &'static str;
	const USAGE_ERROR: u8 = 2;
	const RUNS_COMMANDS: bool = false;

	fn rewrite_argv(argv: Vec<OsString>) -> Result<Vec<OsString>, String> {
		Ok(argv)
	}

	fn run(self, host: &mut Host) -> i32;
}

/// Trait implemented by `matches_parser!` to build a `Utility` from `ArgMatches`.
pub trait FromMatches: Sized {
	fn from_arg_matches_checked(matches: clap::ArgMatches) -> Self;
}

/// Parse CLI args and dispatch `Utility::run`, printing clap errors to stderr.
pub fn dispatch<U: Utility + FromMatches>(name: &str, args: &[String]) -> i32 {
	let raw_args: Vec<OsString> = args.iter().map(OsString::from).collect();
	let rewritten = match U::rewrite_argv(raw_args) {
		Ok(v) => v,
		Err(msg) => {
			eprintln!("{name}: {msg}");
			return i32::from(U::USAGE_ERROR);
		},
	};
	let mut argv = Vec::with_capacity(rewritten.len() + 1);
	argv.push(OsString::from(name));
	argv.extend(rewritten);
	match U::command().try_get_matches_from(argv) {
		Ok(matches) => {
			let util = U::from_arg_matches_checked(matches);
			let mut host = Host::for_process(name);
			util.run(&mut host)
		},
		Err(err) => {
			let code = match err.kind() {
				clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion => 0,
				_ => i32::from(U::USAGE_ERROR),
			};
			let _ = err.print();
			code
		},
	}
}

/// Usage string helper matching `uucore::format_usage`.
pub fn format_usage(usage: &str) -> String {
	usage.to_string()
}

/// Generates `clap::CommandFactory` and `FromMatches` from a `clap::Command` builder.
#[macro_export]
macro_rules! matches_parser {
	($ty:ty, $app:ident) => {
		impl clap::CommandFactory for $ty {
			fn command() -> clap::Command {
				$app()
			}

			fn command_for_update() -> clap::Command {
				$app()
			}
		}

		impl $crate::host::FromMatches for $ty {
			fn from_arg_matches_checked(matches: clap::ArgMatches) -> Self {
				Self { matches }
			}
		}
	};
}

pub use crate::matches_parser;

#[cfg(test)]
#[allow(dead_code)]
pub struct Capture {
	stdout_bytes: Vec<u8>,
	stderr_bytes: Vec<u8>,
	stdout_str: String,
	stderr_str: String,
}

#[cfg(test)]
#[allow(dead_code)]
impl Capture {
	pub fn out(&self) -> String {
		self.stdout_str.clone()
	}

	pub fn err(&self) -> String {
		self.stderr_str.clone()
	}

	pub fn out_bytes(&self) -> &[u8] {
		&self.stdout_bytes
	}
}

#[cfg(test)]
#[allow(dead_code)]
pub fn run_util<U: Utility + FromMatches>(
	args: &[&str],
	stdin: impl AsRef<[u8]>,
	cwd: impl AsRef<Path>,
) -> (i32, Capture) {
	run_util_named::<U>(U::NAME, args, stdin, cwd, &[])
}

#[cfg(test)]
#[allow(dead_code)]
pub fn run_util_named<U: Utility + FromMatches>(
	name: &str,
	args: &[&str],
	stdin: impl AsRef<[u8]>,
	cwd: impl AsRef<Path>,
	env_vars: &[(&str, &str)],
) -> (i32, Capture) {
	let raw_args: Vec<OsString> = args.iter().map(OsString::from).collect();
	let rewritten = match U::rewrite_argv(raw_args) {
		Ok(v) => v,
		Err(msg) => {
			let stderr_str = format!("{name}: {msg}\n");
			return (
				i32::from(U::USAGE_ERROR),
				Capture {
					stdout_bytes: Vec::new(),
					stderr_bytes: stderr_str.as_bytes().to_vec(),
					stdout_str: String::new(),
					stderr_str,
				},
			);
		},
	};
	let mut argv = Vec::with_capacity(rewritten.len() + 1);
	argv.push(OsString::from(name));
	argv.extend(rewritten);
	let stdout_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
	let stderr_buf = Arc::new(Mutex::new(Vec::<u8>::new()));
	let mut env_map: HashMap<String, String> = env::vars().collect();
	for (k, v) in env_vars {
		env_map.insert((*k).to_string(), (*v).to_string());
	}
	match U::command().try_get_matches_from(argv) {
		Ok(matches) => {
			let util = U::from_arg_matches_checked(matches);
			let mut host = Host {
				stdin: Box::new(io::Cursor::new(stdin.as_ref().to_vec())),
				stdout: OutputStream::Buffer(Arc::clone(&stdout_buf)),
				stderr: OutputStream::Buffer(Arc::clone(&stderr_buf)),
				name: name.to_string(),
				cwd: cwd.as_ref().to_path_buf(),
				env: env_map,
				fs: BlockingFs,
			};
			let exit_code = util.run(&mut host);
			let stdout_bytes = stdout_buf.lock().unwrap().clone();
			let stderr_bytes = stderr_buf.lock().unwrap().clone();
			let stdout_str = String::from_utf8_lossy(&stdout_bytes).into_owned();
			let stderr_str = String::from_utf8_lossy(&stderr_bytes).into_owned();
			(exit_code, Capture { stdout_bytes, stderr_bytes, stdout_str, stderr_str })
		},
		Err(err) => {
			let rendered = err.to_string();
			match err.kind() {
				clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion => (
					0,
					Capture {
						stdout_bytes: rendered.as_bytes().to_vec(),
						stderr_bytes: Vec::new(),
						stdout_str: rendered,
						stderr_str: String::new(),
					},
				),
				_ => (
					i32::from(U::USAGE_ERROR),
					Capture {
						stdout_bytes: Vec::new(),
						stderr_bytes: rendered.as_bytes().to_vec(),
						stdout_str: String::new(),
						stderr_str: rendered,
					},
				),
			}
		},
	}
}
