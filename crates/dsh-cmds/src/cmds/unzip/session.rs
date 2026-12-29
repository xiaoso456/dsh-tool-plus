//! Does with one archive after the other what the command line asks for.

use std::{
	fs::{self, File},
	io::{self, Read, Seek},
};

use super::{
	archive::{Archive, Cursor, End, Unreadable},
	charset::Charsets,
	console::{Code, Console},
	directory::{Directory, hint_at_damage},
	disk,
	extract::{Extractor, Work},
	info,
	list::{self, Listing, show_comment},
	names::Naming,
	options::{Extraction, Format, Mode, Options, Report, Target, Task},
	password::Passwords,
	place::{Place, Rules},
	select::Selection,
};
use crate::host::strerror;

/// What became of an archive.
pub enum Outcome {
	Done(Code),
	/// There is no such file, or it is no archive at all.
	Missing,
	IsDirectory,
}

pub struct Session<'a> {
	options: &'a Options,
	naming: Naming,
	pub console: Console,
	/// There was a file that is no archive.
	pub met_other_file: bool,
	work: Option<Work<'a>>,
}

impl<'a> Session<'a> {
	pub fn new(options: &'a Options, mut console: Console) -> Self {
		let mut charsets = Charsets::of_system();
		if let Some(name) = options.charset.as_ref().filter(|name| !charsets.force(name)) {
			console.tell(format!("warning:  unknown character encoding {name}\n"));
		}
		let work = match &options.task {
			Task::Extract(how) => Some(work(options, how)),
			_ => None,
		};
		if work.as_ref().is_some_and(|work| work.how.target == Target::Test) {
			console.keep_together();
		}
		let Options { lowercase, escape, ignore_unicode, .. } = *options;
		let naming = Naming { charsets, lowercase, escape, ignore_unicode };
		Self { options, naming, console, met_other_file: false, work }
	}

	fn is_zipinfo(&self) -> bool {
		self.options.mode == Mode::Zipinfo
	}

	/// The name in front of messages from the middle of nowhere.
	fn head(&self, name: &str) -> String {
		if self.options.quiet > 0 || self.is_zipinfo() { format!("[{name}]\n") } else { String::new() }
	}

	pub fn process(&mut self, name: &str) -> Outcome {
		let data = match fs::metadata(name) {
			Ok(data) if data.is_dir() => return Outcome::IsDirectory,
			Ok(data) => data,
			Err(_) => return Outcome::Missing,
		};
		let archive = match open(name) {
			Ok(archive) => archive,
			Err(error) => {
				self.console.tell(format!("error:  cannot open zipfile [ {name} ]\n        {}\n", strerror(&error)));
				return Outcome::Missing;
			},
		};
		let named = match &self.options.task {
			Task::Report(report) => report.header,
			Task::Stamp => false,
			_ => self.options.quiet == 0,
		};
		if named {
			self.console.say(format!("Archive:  {name}\n"));
		}
		let (end, code) = match self.find_end(&archive) {
			Ok(end) => end,
			Err(()) => {
				if may_run(&data) {
					self.console.tell(format!("note:  {name} may be a plain executable, not an archive\n"));
				}
				self.met_other_file = true;
				return Outcome::Missing;
			},
		};
		if matches!(self.options.task, Task::ShowComment) {
			return Outcome::Done(code);
		}
		Outcome::Done(code.max(self.go_through(&archive, end)))
	}

	/// Finds the end of the archive and shows what is there.
	fn find_end(&mut self, archive: &Archive) -> Result<(End, Code), ()> {
		// zipinfo is for finding out what is wrong, so it looks everywhere.
		const LAST: u64 = 80_000;
		let name = &archive.name;
		let mut end = match archive.find_end(if self.is_zipinfo() { archive.length } else { LAST }) {
			Ok(Some(end)) => end,
			Ok(None) => {
				let head = self.head(name);
				self.console.tell(format!(
					"{head}  End-of-central-directory signature not found.  Either this file is not\n\
					\x20 a zipfile, or it constitutes one disk of a multi-part archive.  In the\n\
					\x20 latter case the central directory and zipfile comment will be found on\n\
					\x20 the last disk(s) of this archive.\n"
				));
				return Err(());
			},
			Err(error) => {
				self.console.tell(format!("error:  cannot read {name}: {}\n", strerror(&error)));
				return Err(());
			},
		};
		let code = self.show_comment(&end);
		match archive.complete(&mut end) {
			Ok(true) => {},
			Ok(false) => {
				let head = self.head(name);
				self.console.tell(format!(
					"{head}error: End-of-centdir-64 signature not where expected (prepended bytes?)\n\
					\x20 (attempting to process anyway)\n"
				));
			},
			Err(Unreadable) => {
				let head = self.head(name);
				self.console.tell(format!(
					"{head}fatal error: read failure while seeking for End-of-centdir-64 signature.\n\
					\x20 This zipfile is corrupt.\n"
				));
				return Err(());
			},
		}
		if let Task::Report(report) = &self.options.task {
			info::show_end(report, archive, &end, &mut self.console);
		}
		Ok((end, code))
	}

	/// Shows the comment of the archive if it is asked for.
	fn show_comment(&mut self, end: &End) -> Code {
		let truncated = end.comment.len() < end.comment_length.into();
		let verbose = matches!(self.options.task, Task::Report(Report { format: Format::Verbose, .. }));
		let wanted = match &self.options.task {
			Task::ShowComment => true,
			Task::Stamp => false,
			Task::Report(report) => report.comment || verbose,
			Task::List { .. } | Task::Extract(_) => self.options.quiet == 0,
		};
		if !wanted {
			return Code::Fine;
		}
		let text = self.naming.charsets.decode_plain(&end.comment);
		let console = &mut self.console;
		if verbose {
			if end.comment_length == 0 {
				console.say("There is no zipfile comment.\n");
				return Code::Fine;
			}
			let length = end.comment_length;
			console.say(format!("The zipfile comment is {length} bytes long and contains the following text:\n"));
			console.say("======================== zipfile comment begins ==========================\n");
			show_comment(&text, console);
			console.say("========================= zipfile comment ends ===========================\n");
			if truncated {
				console.say("\n  The zipfile comment is truncated.\n");
			}
		} else if end.comment_length > 0 {
			show_comment(&text, console);
			if truncated {
				console.tell("\ncaution:  zipfile comment truncated\n");
			}
		}
		if truncated { Code::Warning } else { Code::Fine }
	}

	fn go_through(&mut self, archive: &Archive, mut end: End) -> Code {
		let name = &archive.name;
		let zipinfo = self.is_zipinfo();
		let console = &mut self.console;
		let (disk, first) = (end.disk, end.first_disk);
		let mut worst = Code::Fine;
		if zipinfo && disk > first {
			console.tell(format!(
				"\n   [{name}]:\n\
				\x20    Zipfile is disk {disk} of a multi-disk archive, and this is not the disk on\n\
				\x20    which the central zipfile directory begins (disk {first}).\n"
			));
			return Code::Nothing;
		} else if zipinfo && disk < first {
			console.tell(format!(
				"\nwarning [{name}]:  end-of-central-directory record claims this\n\
				\x20 is disk {disk} but that the central directory starts on disk {first}; this is a\n\
				\x20 contradiction.  Attempting to process anyway.\n"
			));
			worst = Code::Warning;
		} else if !zipinfo && disk != 0 {
			console.tell(format!(
				"warning [{name}]:  zipfile claims to be last disk of a multi-part archive;\n\
				\x20 attempting to process anyway, assuming all parts have been concatenated\n\
				\x20 together in order.  Expect \"errors\" and warnings...true multi-part support\n\
				\x20 doesn't exist yet (coming soon).\n"
			));
			worst = Code::Warning;
		}

		let mut shift = i64::try_from(i128::from(end.at) - i128::from(end.expected())).unwrap_or(i64::MIN);
		if shift < 0 {
			let missing = shift.unsigned_abs();
			console.tell(format!(
				"error [{name}]:  missing {missing} bytes in zipfile\n  (attempting to process anyway)\n"
			));
			worst = Code::Error;
		} else if shift > 0 && end.offset == 0 && end.size != 0 {
			console.tell(format!(
				"error [{name}]:  NULL central directory offset\n  (attempting to process anyway)\n"
			));
			end.offset = std::mem::take(&mut shift).unsigned_abs();
			worst = Code::Error;
		} else if shift > 0 {
			let ending = if shift == 1 { "" } else { "s" };
			console.tell(format!(
				"warning [{name}]:  {shift} extra byte{ending} at beginning or within zipfile\n\
				\x20 (attempting to process anyway)\n"
			));
			worst = Code::Warning;
		}
		if end.expected() == 0 && end.size == 0 {
			if let Task::Report(report) = &self.options.task {
				let start = if report.format == Format::Verbose { "\n  " } else { "" };
				console.say(format!("{start}Empty zipfile.\n"));
			} else {
				console.tell(format!("warning [{name}]:  zipfile is empty\n"));
			}
			return worst.max(Code::Warning);
		}

		let start = end.offset.checked_add_signed(shift).filter(|start| i64::try_from(*start).is_ok());
		let Some(start) = start else {
			console.tell(format!("error [{name}]:  attempt to seek before beginning of zipfile\n"));
			hint_at_damage(console);
			return Code::Damaged;
		};
		let mut cursor = archive.cursor();
		if !starts_directory(&mut cursor, start) {
			if shift == 0 || !starts_directory(&mut cursor, end.offset) {
				console.tell(format!("error [{name}]:  start of central directory not found;\n  zipfile corrupt.\n"));
				hint_at_damage(console);
				return Code::Damaged;
			}
			console.tell(format!(
				"error [{name}]:  reported length of central directory is\n\
				\x20 {} bytes too long (Atari STZip zipfile?  J.H.Holm ZIPSPLIT 1.1\n\
				\x20 zipfile?).  Compensating...\n",
				-i128::from(shift)
			));
			shift = 0;
			worst = Code::Error;
		}
		worst.max(self.act(archive, &end, cursor, shift))
	}

	/// `cursor` is at the first entry, and everything `shift` bytes behind its place.
	fn act(&mut self, archive: &Archive, end: &End, cursor: Cursor, shift: i64) -> Code {
		let options = self.options;
		let selection = Selection::new(&options.wanted, &options.unwanted, options.style);
		let mut directory = Directory::new(cursor, end, &self.naming, selection);
		let console = &mut self.console;
		match &options.task {
			Task::ShowComment => Code::Fine,
			Task::List { long } => {
				Listing { naming: &self.naming, long: *long, quiet: options.quiet }.show(&mut directory, console)
			},
			Task::Report(report) => info::show(report, &self.naming, &mut directory, console),
			Task::Stamp => {
				let (latest, code) = list::latest(&mut directory, console);
				latest.map_or(code, |latest| code.max(stamp(&archive.name, latest, options.quiet, console)))
			},
			Task::Extract(_) => match &mut self.work {
				Some(work) => {
					if let (Target::Disk, Some(path)) = (work.how.target, &work.how.directory)
						&& let Err(code) = work.place.enter(path, console)
					{
						return code;
					}
					Extractor::new(work, archive, &self.naming, shift, console).run(&mut directory, end)
				},
				None => Code::Fine,
			},
		}
	}
}

fn work<'a>(options: &Options, how: &'a Extraction) -> Work<'a> {
	let rules = Rules {
		flat: how.flat,
		parents: how.parents,
		controls: how.controls,
		keep_versions: how.keep_versions,
		existing_only: how.freshen,
	};
	Work {
		how,
		quiet: options.quiet > 0,
		silent: options.quiet > 1,
		everything: options.everything,
		existing: how.existing,
		passwords: Passwords::new(options.password.clone()),
		place: Place::new(rules),
		mask: disk::default_mask(),
	}
}

/// Pipes and devices are read before, as archives are read from the end.
fn open(name: &str) -> io::Result<Archive> {
	let mut file = File::open(name)?;
	if !file.metadata()?.is_file() {
		let mut copy = tempfile::tempfile()?;
		io::copy(&mut file, &mut copy)?;
		copy.rewind()?;
		file = copy;
	}
	Archive::new(name.to_owned(), file)
}

fn starts_directory(cursor: &mut Cursor, at: u64) -> bool {
	let mut signature = [0; 4];
	let read = cursor.go_to(at).and_then(|()| cursor.read_exact(&mut signature));
	read.is_ok() && signature == *super::archive::CENTRAL && cursor.go_to(at).is_ok()
}

#[cfg(unix)]
fn may_run(data: &fs::Metadata) -> bool {
	std::os::unix::fs::PermissionsExt::mode(&data.permissions()) & 0o100 != 0
}

#[cfg(windows)]
fn may_run(_data: &fs::Metadata) -> bool {
	false
}

/// Gives the archive the time of its latest file.
fn stamp(name: &str, seconds: i64, quiet: u32, console: &mut Console) -> Code {
	let time = filetime::FileTime::from_unix_time(seconds, 0);
	if filetime::set_file_times(name, time, time).is_err() {
		if quiet < 3 {
			console.tell(format!("warning:  cannot set time for {name}\n"));
		}
		return Code::Warning;
	}
	if quiet == 0 {
		console.say(format!("Updated time stamp for {name}.\n"));
	}
	Code::Fine
}
