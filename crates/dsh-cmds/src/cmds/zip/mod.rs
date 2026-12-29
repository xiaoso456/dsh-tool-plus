//! `zip`, with the command line of Info-ZIP's zip 3.0, which is the one on Linux.
//!
//! The format, compression and encryption are those of the crate `zip`. What is
//! here decides what goes into an archive: `syntax` and `options` read the
//! command line, `scan` finds the files, `plan` compares them with the archive,
//! and `pack` writes the entries into a draft that `archive` puts in its place.

mod archive;
mod console;
mod filter;
mod help;
mod line_ends;
mod names;
mod options;
mod pack;
mod plan;
mod scan;
mod source;
mod syntax;
mod tail;

use std::{
	fs::{self, File},
	io::{self, BufRead, BufReader, BufWriter, Read, Seek, Write},
	path::{Path, PathBuf},
	process::Command,
};

use filetime::FileTime;

use self::{
	archive::{Draft, Entry, Existing},
	console::{Code, Console, Fault, number, percent},
	options::{Action, Method, Options, Request},
	pack::{Packed, Packer, Trouble},
	plan::{Fate, Plan},
	source::{Kind, Source},
};
use crate::{
	host::{OutputStream, strerror},
	moment,
};

pub fn run(args: &[String]) -> i32 {
	let variable = |name| std::env::var(name).ok().filter(|value| !value.trim().is_empty());
	let environment = variable("ZIPOPT").or_else(|| variable("ZIP"));
	let lines = || {
		let mut text = Vec::new();
		let _ = io::stdin().read_to_end(&mut text);
		options::names_in(&String::from_utf8_lossy(&text))
	};
	let mut console = Console::new();
	let stdout_is_terminal = OutputStream::Stdout.is_terminal();
	let options = match options::read(environment.as_deref(), args, stdout_is_terminal, lines, &mut console) {
		Ok(Request::Work(options)) => options,
		Ok(Request::Say(text)) => {
			console.answer(text.trim_end_matches('\n'));
			return 0;
		},
		Ok(Request::ShowCommand(args)) => {
			let args: Vec<_> = args.iter().map(|arg| format!("'{arg}'  ")).collect();
			console.answer(&format!("command line:\n'zip'  {}", args.concat()));
			return console.fail(&Fault::new(Code::Aborted, "show command line"));
		},
		Err(fault) => return console.fail(&fault),
	};
	console.quiet = options.quiet;
	match Session::new(&options, &mut console).run() {
		Ok(code) => code,
		Err(fault) => console.fail(&fault),
	}
}

/// Entries and bytes, done and in all.
#[derive(Default)]
struct Progress {
	entries: u64,
	bytes: u64,
	all_entries: u64,
	all_bytes: u64,
	/// Files that could not be read.
	bad_entries: u64,
	bad_bytes: u64,
}

struct Session<'a> {
	options: &'a Options,
	console: &'a mut Console,
	progress: Progress,
	/// Sizes of what the new archive has, before and after packing.
	sizes: (u64, u64),
	entries: u64,
	/// The latest time of a file in the new archive.
	latest: Option<i64>,
	/// What was packed as a whole, for `-m` and `-AC`.
	packed: Vec<Source>,
}

impl<'a> Session<'a> {
	fn new(options: &'a Options, console: &'a mut Console) -> Self {
		Self { options, console, progress: Progress::default(), sizes: (0, 0), entries: 0, latest: None, packed: Vec::new() }
	}

	/// The path of the archive for messages.
	fn shown(&self) -> &'a str {
		self.options.archive.as_deref().unwrap_or("-")
	}

	fn run(mut self) -> Result<i32, Fault> {
		let options = self.options;
		if let Some(log) = &options.log {
			let command: Vec<String> = options.written.iter().chain(&options.operands).cloned().collect();
			self.console.open_log(&log.path, log.append, log.everything, &command)?;
		}
		for warning in &options.warnings {
			self.console.warn(warning);
		}
		let existing = match &options.archive {
			Some(path) => Existing::open(path, self.console)?,
			None => None,
		};
		let entries = existing.as_ref().map_or(&[][..], |existing| &existing.entries);
		if existing.is_none() && options.show_files.is_some() && options.is_archive_only() {
			return Err(Fault::io(Code::Open, self.shown(), &io::ErrorKind::NotFound.into()));
		}
		if entries.is_empty() && options.action != Action::Add {
			self.console.warn(&format!("{} not found or empty", self.shown()));
		}
		let selection = scan::scan(options, entries, self.console)?;
		let plan = Plan::new(options, entries, selection, self.console);
		if let Some(on_screen) = options.show_files {
			self.show_files(entries, &plan, on_screen);
			return Ok(0);
		}
		if !plan.changes() && !self.has_other_work(existing.as_ref()) {
			return self.nothing_to_do(existing.is_some());
		}
		if options.sync && existing.is_some() && plan.is_current {
			self.console.line("Archive is current");
			return Ok(0);
		}
		self.work(existing, plan)
	}

	/// Whether an archive is written although no entry changes.
	fn has_other_work(&self, existing: Option<&Existing>) -> bool {
		let options = self.options;
		let on_archive = options.latest_time || options.adjust || options.junk_prefix || options.entry_comments || options.archive_comment;
		let deletes = options.sync && existing.is_some_and(|existing| !existing.entries.is_empty());
		options.difference || deletes || if existing.is_some() { on_archive } else { options.allow_empty }
	}

	fn nothing_to_do(&mut self, exists: bool) -> Result<i32, Fault> {
		let options = self.options;
		if let Some(path) = options.archive.as_ref().filter(|_| exists && options.test) {
			self.test(Path::new(path))?;
			return Ok(0);
		}
		if matches!(options.action, Action::Update | Action::Freshen) {
			return Ok(Code::Nothing as i32);
		}
		if !exists && (options.latest_time || options.adjust || options.junk_prefix) {
			return Err(Fault::new(Code::NoArchive, self.shown()));
		}
		if options.recurse && options.filter.is_empty() && !options.operands.is_empty() {
			let about = format!("try: zip {} . -i {}", options.written.join(" "), options.operands.join(" "));
			return Err(Fault::new(Code::Nothing, about));
		}
		Err(Fault::new(Code::Nothing, self.shown()))
	}

	fn show_files(&mut self, entries: &[Entry], plan: &Plan, on_screen: bool) {
		let everything = self.options.is_archive_only();
		let title = match self.options.action {
			_ if everything => "Archive contains:",
			Action::Delete => "Would Delete:",
			Action::Freshen => "Would Freshen:",
			Action::Copy => "Would Copy:",
			Action::Add | Action::Update => "Would Add/Update:",
		};
		let mut chosen: Vec<(&str, u64)> = Vec::new();
		for (entry, fate) in entries.iter().zip(&plan.fates) {
			let size = match fate {
				Fate::Replaced(source) => source.size().unwrap_or(0),
				Fate::Copied | Fate::Deleted => entry.size,
				Fate::Stays | Fate::LeftOut if everything => entry.size,
				Fate::Stays | Fate::LeftOut => continue,
			};
			chosen.push((&entry.name, size));
		}
		chosen.extend(plan.new.iter().map(|file| (file.name.as_str(), file.source.size().unwrap_or(0))));
		if on_screen {
			self.console.line(title);
			chosen.iter().for_each(|(name, _)| self.console.line(&format!("  {name}")));
		}
		let bytes: u64 = chosen.iter().map(|(_, size)| size).sum();
		self.console.answer(&format!("Total {} entries ({bytes} bytes)", chosen.len()));
	}

	fn work(mut self, mut existing: Option<Existing>, plan: Plan) -> Result<i32, Fault> {
		let options = self.options;
		(self.progress.all_entries, self.progress.all_bytes) = (plan.entries, plan.bytes);
		// Entries may come from standard input as well, which is read when it is their turn.
		let stdin: Box<dyn Read> = Box::new(io::stdin());
		let Some(archive) = &options.archive else {
			let stdout = BufWriter::with_capacity(1 << 16, binary_stdout().map_err(|error| Fault::io(Code::Write, "-", &error))?);
			self.fill(Packer::into_stream(options, stdout, stdin), None, plan)?;
			return Ok(self.end(None));
		};
		let target = options.output.as_ref().unwrap_or(archive);
		let draft = Draft::new(target, options.temporary.as_deref())?;
		if let Some(existing) = existing.as_mut().filter(|existing| existing.prefix > 0 && !options.junk_prefix && !options.difference) {
			draft.copy_prefix(existing, archive)?;
		}
		let file = draft.file().map_err(|error| Fault::io(Code::Temporary, target, &error))?;
		self.fill(Packer::into_file(options, file, stdin)?, existing.as_mut(), plan)?;
		// Windows does not replace a file that is open.
		drop(existing);
		if options.test {
			self.test(draft.path())?;
		}
		draft.publish()?;
		Ok(self.end(Some(Path::new(target))))
	}

	fn fill<W: Write + Seek>(
		&mut self,
		mut packer: Packer<'_, W>,
		mut existing: Option<&mut Existing>,
		plan: Plan,
	) -> Result<(), Fault> {
		let comments = self.ask_entry_comments(existing.as_deref(), &plan);
		let mut comments = comments.into_iter();
		if let Some(Existing { reader, entries, .. }) = &mut existing {
			for (entry, fate) in entries.iter().zip(plan.fates) {
				match fate {
					Fate::LeftOut => {},
					Fate::Stays => self.copy(&mut packer, reader, entry)?,
					Fate::Copied => {
						self.begin(" copying", &entry.name, Some(entry.size));
						self.copy(&mut packer, reader, entry)?;
						self.console.part("\n");
						self.advance(entry.packed);
					},
					Fate::Deleted => {
						self.begin("deleting", &entry.name, Some(entry.size));
						self.console.part("\n");
						self.advance(entry.packed);
					},
					Fate::Replaced(source) => {
						let verb = if self.options.action == Action::Freshen { "freshening" } else { "updating" };
						let comment = comments.next().flatten().unwrap_or_else(|| entry.comment.clone());
						if !self.add(&mut packer, verb, &entry.name, source, &comment)? {
							self.console.warn(&format!("will just copy entry over: {}", entry.name));
							self.copy(&mut packer, reader, entry)?;
						}
					},
				}
			}
		}
		for file in plan.new {
			let comment = comments.next().flatten().unwrap_or_default();
			self.add(&mut packer, "  adding", &file.name, file.source, &comment)?;
		}
		self.packed.extend(plan.up_to_date);

		let Progress { bad_entries, bad_bytes, entries, bytes, .. } = self.progress;
		if bad_entries > 0 {
			self.console.line(&format!(
				"\nzip warning: Not all files were readable\n  files/entries read:  {} ({} bytes)  skipped:  {bad_entries} ({} bytes)",
				entries - bad_entries,
				number(bytes - bad_bytes),
				number(bad_bytes),
			));
		}
		let old = existing.map(|existing| existing.reader.comment().to_vec()).unwrap_or_default();
		let comment = if self.options.archive_comment { self.ask_archive_comment(&old) } else { old };
		if self.options.display.global_dots {
			self.console.part_on_screen("\n");
		}
		if self.entries == 0 {
			self.console.warn("zip file empty");
		}
		if self.options.verbose > 0 {
			let (size, packed) = self.sizes;
			let savings = percent(size, packed);
			self.console.line(&format!("total bytes={size}, compressed={packed} -> {savings}% savings"));
		}
		packer.finish(comment)
	}

	/// The beginning of the line about an entry.
	fn begin(&mut self, verb: &str, name: &str, size: Option<u64>) {
		let display = self.options.display;
		let mut text = String::new();
		if display.volume {
			text.push_str("1>1: ");
		}
		if display.counts {
			let Progress { entries, all_entries, .. } = self.progress;
			text.push_str(&format!("{entries:3}/{:3} ", all_entries.saturating_sub(entries)));
		}
		if display.bytes {
			let Progress { bytes, all_bytes, .. } = self.progress;
			text.push_str(&format!("[{:>4}/{:>4}] ", number(bytes), number(all_bytes.saturating_sub(bytes))));
		}
		text.push_str(&format!("{verb}: {name}"));
		if let Some(size) = size.filter(|_| display.size) {
			text.push_str(&format!(" ({})", number(size)));
		}
		self.console.part(&text);
	}

	fn advance(&mut self, bytes: u64) {
		self.progress.entries += 1;
		self.progress.bytes += bytes;
	}

	fn count(&mut self, size: u64, packed: u64, changed: Option<i64>) {
		self.entries += 1;
		self.sizes = (self.sizes.0 + size, self.sizes.1 + packed);
		self.latest = self.latest.max(changed);
	}

	fn copy<W: Write + Seek>(&mut self, packer: &mut Packer<'_, W>, reader: &mut archive::Reader, entry: &Entry) -> Result<(), Fault> {
		packer.copy(reader, entry.index)?;
		let changed = entry.seconds.or_else(|| entry.dos.seconds());
		self.count(entry.size, entry.packed, changed.filter(|_| !entry.is_directory()));
		Ok(())
	}

	/// `false` if the file cannot be read.
	fn add<W: Write + Seek>(
		&mut self,
		packer: &mut Packer<'_, W>,
		verb: &str,
		name: &str,
		source: Source,
		comment: &str,
	) -> Result<bool, Fault> {
		self.begin(verb, name, Some(source.size().unwrap_or(0)));
		let expected = source.size().unwrap_or(0);
		let Packed { size, packed, method, is_whole } = match packer.add(name, &source, comment, self.console) {
			Ok(packed) => packed,
			Err(Trouble::Fatal(fault)) => return Err(fault),
			Err(Trouble::Unreadable(error)) => {
				self.console.line(&format!("zip warning: {}", strerror(&error)));
				self.console.warn(&format!("could not open for reading: {name}"));
				if self.options.must_match {
					return Err(Fault::io(Code::Open, format!("was zipping {name}"), &error));
				}
				self.progress.bad_entries += 1;
				self.progress.bad_bytes += expected;
				self.advance(expected);
				return Ok(false);
			},
		};
		let sizes = if self.options.verbose > 0 { format!("\t(in={size}) (out={packed})") } else { String::new() };
		let saved = percent(size, packed);
		self.console.part(&match method {
			Method::Store => format!("{sizes} (stored 0%)\n"),
			Method::Deflate => format!("{sizes} (deflated {saved}%)\n"),
			Method::Bzip2 => format!("{sizes} (bzipped {saved}%)\n"),
		});
		self.advance(expected);
		self.count(size, packed, (source.kind != Kind::Directory).then_some(source.changed.seconds));
		if is_whole {
			self.packed.push(source);
		} else {
			self.progress.bad_entries += 1;
			self.progress.bad_bytes += expected.saturating_sub(size);
		}
		Ok(true)
	}

	/// Where comments are typed: at the terminal if standard input is used up.
	fn comment_input(&self) -> Box<dyn BufRead> {
		if !self.options.stdin_taken {
			return Box::new(io::stdin().lock());
		}
		match File::open(if cfg!(windows) { "CONIN$" } else { "/dev/tty" }) {
			Ok(terminal) => Box::new(BufReader::new(terminal)),
			Err(_) => Box::new(io::empty()),
		}
	}

	/// One comment for each entry that will be written, `None` where no line was left.
	/// The library wants to know them before the contents, so they are asked for first.
	fn ask_entry_comments(&mut self, existing: Option<&Existing>, plan: &Plan) -> Vec<Option<String>> {
		if !self.options.entry_comments {
			return Vec::new();
		}
		let replaced = existing.iter().flat_map(|existing| existing.entries.iter().zip(&plan.fates));
		let replaced = replaced.filter(|(_, fate)| matches!(fate, Fate::Replaced(_))).map(|(entry, _)| entry.name.as_str());
		let mut input = self.comment_input();
		let mut comments = Vec::new();
		for name in replaced.chain(plan.new.iter().map(|file| file.name.as_str())) {
			self.console.line_on_screen(&format!("Enter comment for {name}:"));
			comments.push(read_line(&mut *input));
		}
		comments
	}

	fn ask_archive_comment(&mut self, old: &[u8]) -> Vec<u8> {
		if !old.is_empty() {
			self.console.line_on_screen("current zip file comment is:");
			self.console.line_on_screen(String::from_utf8_lossy(old).trim_end_matches(['\r', '\n']));
		}
		self.console.line_on_screen("enter new zip file comment (end with .):");
		let mut input = self.comment_input();
		let lines: Vec<String> = std::iter::from_fn(|| read_line(&mut *input)).take_while(|line| line != ".").collect();
		lines.join("\r\n").into_bytes()
	}

	fn test(&mut self, archive: &Path) -> Result<(), Fault> {
		let shown = self.shown();
		let good = if let Some(command) = &self.options.test_command {
			run_test(command, archive).unwrap_or(false)
		} else {
			let faults = archive::verify(archive, self.options.password.as_deref()).unwrap_or_else(|error| vec![error.to_string()]);
			faults.iter().for_each(|fault| self.console.answer(fault));
			faults.is_empty()
		};
		if !good {
			self.console.answer(&format!("test of {shown} FAILED"));
			return Err(Fault::new(Code::Test, "original files unmodified"));
		}
		self.console.line(&format!("test of {shown} OK"));
		Ok(())
	}

	/// What follows when the archive is in its place.
	fn end(&mut self, archive: Option<&Path>) -> i32 {
		if let Some(archive) = archive.filter(|_| self.options.latest_time) {
			match self.latest {
				Some(latest) => {
					let time = FileTime::from_unix_time(moment::round_up(latest), 0);
					if let Err(error) = filetime::set_file_mtime(archive, time) {
						self.console.warn(&format!("could not set the time of the archive: {}", strerror(&error)));
					}
				},
				None => self.console.warn("zip file has only directories, can't make it as old as latest entry"),
			}
		}
		#[cfg(windows)]
		if self.options.clear_archive_bit {
			for source in self.packed.iter().filter(|source| !source.clear_archive_bit()) {
				self.console.warn(&format!("Could not clear archive bit for: {}", source.path.display()));
			}
		}
		if self.options.move_files {
			self.remove_packed();
		}
		self.console.close_log(self.progress.all_entries, self.progress.all_bytes);
		if self.progress.bad_entries > 0 { Code::Open as i32 } else { 0 }
	}

	fn remove_packed(&mut self) {
		let packed = std::mem::take(&mut self.packed);
		let (directories, files): (Vec<_>, Vec<_>) = packed.into_iter().partition(|source| source.kind == Kind::Directory);
		for file in files.into_iter().filter(|source| source.kind != Kind::Stdin) {
			if fs::remove_file(&file.path).is_err() {
				self.console.warn(&format!("error deleting {}", file.path.display()));
			}
		}
		let mut directories: Vec<PathBuf> = directories.into_iter().map(|source| source.path).collect();
		// Those inside of others first. One that still has something in it stays.
		directories.sort_unstable();
		for directory in directories.iter().rev() {
			let _ = fs::remove_dir(directory);
		}
	}
}

/// The next line without its end, or `None` if there is none.
fn read_line(input: &mut dyn BufRead) -> Option<String> {
	let mut line = Vec::new();
	let count = input.read_until(b'\n', &mut line).unwrap_or(0);
	(count > 0).then(|| String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_owned())
}

/// Runs a command of the user on the archive, which `{}` in it stands for.
fn run_test(command: &str, archive: &Path) -> io::Result<bool> {
	let archive = archive.display().to_string();
	// No name on Windows has a quote in it.
	let archive = if cfg!(windows) { format!("\"{archive}\"") } else { format!("'{}'", archive.replace('\'', r"'\''")) };
	let line = match command.split_once("{}") {
		Some((before, after)) => format!("{before} {archive} {after}"),
		None => format!("{command} {archive}"),
	};
	#[cfg(windows)]
	let mut shell = {
		use std::os::windows::process::CommandExt;
		let mut shell = Command::new("cmd");
		// `cmd` takes off the outer quotes and leaves the rest alone.
		shell.raw_arg(format!("/D /S /C \"{line}\""));
		shell
	};
	#[cfg(not(windows))]
	let mut shell = {
		let mut shell = Command::new("sh");
		shell.arg("-c").arg(line);
		shell
	};
	Ok(shell.status()?.success())
}

/// Standard output without the line buffer, which is of no use to an archive.
fn binary_stdout() -> io::Result<File> {
	#[cfg(unix)]
	let owned = std::os::fd::AsFd::as_fd(&io::stdout()).try_clone_to_owned()?;
	#[cfg(windows)]
	let owned = std::os::windows::io::AsHandle::as_handle(&io::stdout()).try_clone_to_owned()?;
	Ok(File::from(owned))
}
