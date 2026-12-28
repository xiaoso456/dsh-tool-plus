//! `gzip`, `gunzip` and `zcat`, as GNU gzip has them on Linux.

mod decode;
mod encode;
mod files;
mod list;
mod names;
mod options;

use std::{
	fs::{self, File},
	io::{self, BufRead, Read, Write},
	path::{Path, PathBuf},
};

use filetime::FileTime;

use self::{
	decode::{Decoded, Fault, Input, Oddity, Stored},
	files::Draft,
	list::{Row, Table, ratio},
	options::{HELP, Mode, Options, Request},
};
use crate::{
	files::other_links,
	host::{Host, strerror},
};

const FAILED: i32 = 1;
const WARNED: i32 = 2;
/// The commands are one program, and it goes by this name in messages.
const PROGRAM: &str = "gzip";

const LICENSE: &str = "\
gzip of dsh-cmds, MIT License.
It contains zlib, Copyright (C) 1995-2026 Jean-loup Gailly and Mark Adler.
The software is provided \"as is\", without warranty of any kind.
";

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(PROGRAM);
	let request = match options::parse(name, host.var("GZIP"), args) {
		Ok(request) => request,
		Err(message) => {
			host.error(&message, FAILED);
			if !message.contains("suffix '") && !message.starts_with("suffix ") {
				let _ = writeln!(host.stderr, "Try `gzip --help' for more information.");
			}
			return FAILED;
		},
	};
	let text = match request {
		Request::Work(options) => return Session::new(&mut host, &options).run(),
		Request::Help => HELP.to_owned(),
		Request::License => LICENSE.to_owned(),
		Request::Version => format!("gzip (dsh-cmds) {}\n", env!("CARGO_PKG_VERSION")),
	};
	match host.stdout.write_all(text.as_bytes()).and_then(|()| host.stdout.flush()) {
		Ok(()) => 0,
		Err(error) => {
			host.error(format!("stdout: {}", strerror(&error)), FAILED);
			FAILED
		},
	}
}

/// Work on one file ended; the message was written.
struct Stop;

struct Session<'a> {
	host: &'a mut Host,
	options: &'a Options,
	table: Table,
	code: i32,
}

/// Where the data of one input comes from.
#[derive(Clone, Copy)]
enum Source<'a> {
	Stdin,
	File(&'a Path),
}

impl<'a> Source<'a> {
	/// What messages call it.
	fn shown(self) -> &'a Path {
		match self {
			Self::Stdin => Path::new("stdin"),
			Self::File(path) => path,
		}
	}
}

/// Where the data of one input goes.
enum Target<'a> {
	Stdout,
	Nowhere,
	File { path: PathBuf, input: &'a Path, like: &'a fs::Metadata },
}

impl<'a> Session<'a> {
	fn new(host: &'a mut Host, options: &'a Options) -> Self {
		let table = Table::new(options.verbose, options.quiet);
		Self { host, options, table, code: 0 }
	}

	fn run(mut self) -> i32 {
		if self.options.ascii && !self.options.quiet {
			self.say(&format!("{PROGRAM}: option --ascii ignored on this system\n"));
		}
		let stdin = ["-".to_owned()];
		let operands = if self.options.operands.is_empty() { &stdin[..] } else { &self.options.operands };
		for operand in operands {
			let _ = if operand == "-" { self.treat_stdin() } else { self.treat_named(Path::new(operand), false) };
		}
		let mut stdout = self.host.stdout_clone();
		let ended = if self.options.mode == Mode::List { self.table.finish(&mut stdout) } else { Ok(()) };
		if let Err(error) = ended.and_then(|()| stdout.flush()) {
			let _ = self.fail(Path::new("stdout"), &strerror(&error));
		}
		self.code
	}

	fn say(&mut self, text: &str) {
		let _ = write!(self.host.stderr, "{text}");
	}

	/// A message about something that is left as it is.
	fn warn(&mut self, message: &str) -> Stop {
		if !self.options.quiet {
			self.say(&format!("{message}\n"));
		}
		self.code = if self.code == 0 { WARNED } else { self.code };
		Stop
	}

	fn fail(&mut self, path: &Path, reason: &str) -> Stop {
		self.say(&format!("{PROGRAM}: {}: {reason}\n", path.display()));
		self.code = FAILED;
		Stop
	}

	fn fail_decoding(&mut self, path: &Path, fault: &Fault) -> Stop {
		let name = path.display();
		let reasons = match fault {
			Fault::Read(error) | Fault::Write(error) => return self.fail(path, &strerror(error)),
			Fault::Unsupported(rest) => {
				self.say(&format!("{PROGRAM}: {name}{rest}\n"));
				self.code = FAILED;
				return Stop;
			},
			Fault::Truncated => vec!["unexpected end of file"],
			Fault::Unknown => vec!["not in gzip format"],
			Fault::Format => vec!["invalid compressed data--format violated"],
			Fault::Sums { crc, length } => [
				crc.then_some("invalid compressed data--crc error"),
				length.then_some("invalid compressed data--length error"),
			]
			.into_iter()
			.flatten()
			.collect(),
		};
		for reason in reasons {
			// The empty line is for scripts that look for the message at the start of one.
			self.say(&format!("\n{PROGRAM}: {name}: {reason}\n"));
		}
		self.code = FAILED;
		Stop
	}

	fn compresses(&self) -> bool {
		self.options.mode == Mode::Compress
	}

	fn target_is_stdout(&self) -> bool {
		self.options.to_stdout && matches!(self.options.mode, Mode::Compress | Mode::Decompress)
	}

	fn treat_stdin(&mut self) -> Result<(), Stop> {
		if !self.options.force && !self.options.presume_input_tty {
			let refusal = if self.compresses() {
				self.host.stdout.is_terminal().then_some("written to a terminal. Use -f to force compression")
			} else {
				self.host.stdin_is_terminal().then_some("read from a terminal. Use -f to force decompression")
			};
			if let Some(refusal) = refusal {
				self.say(&format!("{PROGRAM}: compressed data not {refusal}.\nFor help, type: gzip -h\n"));
				self.code = FAILED;
				return Err(Stop);
			}
		}
		let like = self.host.stdin_file();
		let target = if matches!(self.options.mode, Mode::List | Mode::Test) { Target::Nowhere } else { Target::Stdout };
		let stdin = Box::new(io::stdin().lock());
		self.convert(Source::Stdin, stdin, like.as_ref(), target)
	}

	/// `found` when it comes from a directory and not from the command line: then
	/// files that need nothing done are no news.
	fn treat_named(&mut self, given: &Path, found: bool) -> Result<(), Stop> {
		let path = self.find(given)?;
		let metadata = self.stat(&path)?;
		if metadata.is_dir() {
			return if self.options.recursive {
				self.treat_directory(&path)
			} else {
				Err(self.warn(&format!("{PROGRAM}: {} is a directory -- ignored", path.display())))
			};
		}
		if !self.options.to_stdout && !self.options.force && !metadata.is_file() {
			return Err(self.warn(&format!("{PROGRAM}: {} is not a directory or a regular file - ignored", path.display())));
		}
		let replaces = matches!(self.options.mode, Mode::Compress | Mode::Decompress) && !self.options.to_stdout;
		let suffix = self.options.suffix.as_deref();
		let output = if replaces || found && !self.options.to_stdout {
			let existing = names::compressed_suffix(&path, suffix);
			let output = match (self.compresses(), existing) {
				(true, None) => Some(names::with_suffix(&path, suffix.unwrap_or(names::DEFAULT_SUFFIX))),
				(true, Some(existing)) => {
					if self.options.verbose || !found && !self.options.quiet {
						self.say(&format!("{PROGRAM}: {} already has {existing} suffix -- unchanged\n", path.display()));
					}
					return Err(Stop);
				},
				(false, _) => names::decompressed(&path, suffix),
			};
			if output.is_none() && (self.options.verbose || !found) {
				return Err(self.warn(&format!("{PROGRAM}: {}: unknown suffix -- ignored", path.display())));
			}
			Some(output.ok_or(Stop)?)
		} else {
			None
		};

		let file = File::open(&path).map_err(|error| self.fail(&path, &strerror(&error)))?;
		if replaces && !self.options.force {
			let links = other_links(&file, &metadata);
			if links > 0 {
				let links = format!("{links} other link{}", if links == 1 { "" } else { "s" });
				return Err(self.warn(&format!("{PROGRAM}: {} has {links} -- file ignored", path.display())));
			}
		}
		let target = match output {
			Some(output) if replaces => Target::File { path: output, input: &path, like: &metadata },
			_ if self.target_is_stdout() => Target::Stdout,
			_ => Target::Nowhere,
		};
		self.convert(Source::File(&path), Box::new(file), Some(&metadata), target)
	}

	/// The file meant by a name: `x` may stand for `x.gz` when decompressing.
	fn find(&mut self, given: &Path) -> Result<PathBuf, Stop> {
		if self.compresses() {
			return Ok(given.to_path_buf());
		}
		let suffix = self.options.suffix.as_deref();
		let candidates = names::candidates(given, suffix);
		if let Some(found) = candidates.iter().find(|path| path.symlink_metadata().is_ok()) {
			return Ok(found.clone());
		}
		// The message names the file that was most expected.
		Ok(candidates.into_iter().take(2).last().unwrap_or_default())
	}

	fn stat(&mut self, path: &Path) -> Result<fs::Metadata, Stop> {
		let follows = self.options.to_stdout || self.options.force || matches!(self.options.mode, Mode::List | Mode::Test);
		let own = fs::symlink_metadata(path);
		if !follows && own.as_ref().is_ok_and(|metadata| metadata.file_type().is_symlink()) && !path.is_dir() {
			return Err(self.fail(path, "Too many levels of symbolic links"));
		}
		fs::metadata(path).map_err(|error| self.fail(path, &strerror(&error)))
	}

	fn treat_directory(&mut self, directory: &Path) -> Result<(), Stop> {
		let entries = files::entries(directory).map_err(|error| self.fail(directory, &strerror(&error)))?;
		for entry in entries {
			// Links could lead in circles.
			if entry.is_symlink() && entry.is_dir() {
				continue;
			}
			let _ = self.treat_named(&entry, true);
		}
		Ok(())
	}

	fn convert(&mut self, source: Source, from: Box<dyn Read>, like: Option<&fs::Metadata>, target: Target) -> Result<(), Stop> {
		if self.compresses() { self.compress(source, from, like, target) } else { self.decompress(source, from, like, target) }
	}

	fn compress(&mut self, source: Source, mut from: Box<dyn Read>, like: Option<&fs::Metadata>, target: Target) -> Result<(), Stop> {
		let name = source.shown();
		let mut stored = Stored::default();
		if self.options.with_name != Some(false) {
			if let Some(metadata) = like {
				let seconds = FileTime::from_last_modification_time(metadata).unix_seconds();
				stored.time = u32::try_from(seconds).ok().filter(|seconds| *seconds != 0);
				if stored.time.is_none() {
					let _ = self.warn(&format!("{PROGRAM}: {}: warning: file timestamp out of range for gzip format", name.display()));
				}
			}
			if let Source::File(path) = source {
				stored.name = path.file_name().map(|name| name.as_encoded_bytes().to_vec());
			}
		}
		let (level, rsyncable) = (self.options.level, self.options.rsyncable);
		let done = self.write_to(target, None, |session, out, output| {
			let done = encode::encode(&mut *from, out, stored, level, rsyncable);
			drop(from);
			done.map_err(|fault| match fault {
				encode::Fault::Read(error) => session.fail(name, &strerror(&error)),
				encode::Fault::Write(error) => session.fail(output, &strerror(&error)),
			})
		})?;
		self.report(source, &done.1, &ratio(done.0.read, done.0.written, done.0.overhead));
		Ok(())
	}

	fn decompress(&mut self, source: Source, from: Box<dyn Read>, like: Option<&fs::Metadata>, target: Target) -> Result<(), Stop> {
		let name = source.shown();
		let lenient = self.options.force && !matches!(target, Target::File { .. });
		let mut input = Input::new(from);
		let format = decode::read_format(&mut input, lenient).map_err(|fault| self.fail_decoding(name, &fault))?;
		let method = format.method();
		let stored = if self.options.with_name == Some(true) { format.stored() } else { Stored::default() };
		let stored_name = stored.name.as_deref().and_then(names::stored);

		let target = match target {
			Target::File { path, input, like } => {
				let path = stored_name.as_ref().map_or(path, |own| input.with_file_name(own));
				Target::File { path, input, like }
			},
			other => other,
		};
		let (done, output) = self.write_to(target, stored.time, |session, out, output| {
			let done = decode::decode(format, &mut input, out, lenient);
			drop(input);
			done.map_err(|fault| match fault {
				Fault::Write(error) => session.fail(output, &strerror(&error)),
				fault => session.fail_decoding(name, &fault),
			})
		})?;
		match done.oddity {
			None => {},
			Some(Oddity::TrailingGarbage) => {
				let _ = self.warn(&format!("\n{PROGRAM}: {}: decompression OK, trailing garbage ignored", name.display()));
			},
			Some(Oddity::MoreZipEntries) => {
				let _ = self.warn(&format!("{PROGRAM}: {} has more than one entry--rest ignored", name.display()));
			},
		}
		if self.options.mode == Mode::List {
			let shown = match (stored_name, source) {
				(Some(own), _) => PathBuf::from(own),
				(None, Source::Stdin) => PathBuf::from("stdout"),
				(None, Source::File(_)) => names::decompressed(name, self.options.suffix.as_deref()).unwrap_or_else(|| name.to_path_buf()),
			};
			let modified = || like.map(|metadata| FileTime::from_last_modification_time(metadata).unix_seconds());
			return self.list(&done, method, stored.time.map(i64::from).or_else(modified), &shown);
		}
		self.report(source, &output, &ratio(done.written, done.read, done.overhead));
		Ok(())
	}

	fn list(&mut self, done: &Decoded, method: &'static str, time: Option<i64>, name: &Path) -> Result<(), Stop> {
		let row = Row {
			method,
			crc: done.crc,
			time,
			compressed: done.read,
			uncompressed: done.written,
			overhead: done.overhead,
			name: name.display().to_string(),
		};
		let mut stdout = self.host.stdout_clone();
		self.table.add(&row, &mut stdout).map_err(|error| self.fail(Path::new("stdout"), &strerror(&error)))
	}

	/// Runs `work` with the output, then puts a file in place and removes the input.
	/// `work` gets what the output is called too, and it is given back.
	fn write_to<T>(
		&mut self,
		target: Target,
		time: Option<u32>,
		work: impl FnOnce(&mut Self, &mut dyn Write, &Path) -> Result<T, Stop>,
	) -> Result<(T, PathBuf), Stop> {
		let (path, input, like) = match target {
			Target::Nowhere => return Ok((work(self, &mut io::sink(), Path::new(""))?, PathBuf::new())),
			Target::Stdout => {
				let name = PathBuf::from("stdout");
				return Ok((work(self, &mut self.host.stdout_clone(), &name)?, name));
			},
			Target::File { path, input, like } => (path, input, like),
		};
		let replace = self.may_replace(&path)?;
		let mut draft = Draft::beside(&path).map_err(|error| self.fail(&path, &strerror(&error)))?;
		let done = work(self, draft.file(), &path)?;
		draft
			.publish(&path, like, time, replace, self.options.synchronous)
			.map_err(|error| self.fail(&path, &strerror(&error)))?;
		if !self.options.keep {
			fs::remove_file(input).map_err(|error| self.fail(input, &strerror(&error)))?;
		}
		Ok((done, path))
	}

	/// Whether there is a file to replace. Asks when somebody is there to answer.
	fn may_replace(&mut self, path: &Path) -> Result<bool, Stop> {
		if path.symlink_metadata().is_err() {
			return Ok(false);
		}
		if self.options.force {
			return Ok(true);
		}
		self.say(&format!("{PROGRAM}: {} already exists;", path.display()));
		if self.options.presume_input_tty || self.host.stdin_is_terminal() {
			self.say(" do you wish to overwrite (y or n)? ");
			let mut answer = String::new();
			let _ = io::stdin().lock().read_line(&mut answer);
			if answer.trim_start().starts_with(['y', 'Y']) {
				return Ok(true);
			}
		}
		self.say("\tnot overwritten\n");
		self.code = if self.code == 0 { WARNED } else { self.code };
		Err(Stop)
	}

	fn report(&mut self, source: Source, output: &Path, ratio: &str) {
		if !self.options.verbose {
			return;
		}
		let (start, from_stdin) = match source {
			Source::Stdin => (String::new(), true),
			Source::File(path) => (format!("{}:\t", path.display()), false),
		};
		let text = match self.options.mode {
			Mode::Test => format!("{start} OK\n"),
			Mode::Decompress if from_stdin => return,
			_ if from_stdin => format!("{ratio}\n"),
			_ => {
				let kept = self.options.keep && !self.options.to_stdout;
				format!("{start}{ratio} -- {} {}\n", if kept { "created" } else { "replaced with" }, output.display())
			},
		};
		self.say(&text);
	}
}
