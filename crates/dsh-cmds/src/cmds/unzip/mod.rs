//! `unzip` and `zipinfo` with the command line, the messages and the behaviour of UnZip
//! 6.00 as Ubuntu has it. The crate `zip` unpacks the data; all else is here, as that
//! crate cannot read what is not quite as it should be.
//!
//! Many messages are those of Info-ZIP's UnZip, see THIRD_PARTY_NOTICES.md.

mod archive;
mod attributes;
mod bytes;
mod charset;
mod console;
mod cover;
mod directory;
mod disk;
mod extract;
mod fields;
mod help;
mod info;
mod info_fields;
mod list;
mod method;
mod names;
mod options;
mod output;
mod password;
mod place;
mod select;
mod session;
mod unpack;

use std::{env, fs};

use console::{Code, Console, plural};
use options::{Mode, Options, Request, Task};
use session::{Outcome, Session};

use crate::{
	host::strerror,
	pattern::{Pattern, Style},
};

pub fn run(name: &str, args: &[String]) -> i32 {
	let asked = args.first().is_some_and(|arg| arg.starts_with("-Z"));
	let mode = if name == "zipinfo" || asked { Mode::Zipinfo } else { Mode::Unzip };
	let mut console = Console::new();
	let variable = |name: &str| env::var(name).ok();
	let (code, console) = match options::read(mode, variable, args, &mut console) {
		Ok(Request::Say(text)) => {
			console.say(text);
			(Code::Fine, console)
		},
		Ok(Request::Work(options)) => work(&options, console),
		Err(code) => (code, console),
	};
	let code = match console.close() {
		Ok(()) => code,
		Err(error) => {
			eprintln!("{name}: write error: {}", strerror(&error));
			code.max(Code::DiskFull)
		},
	};
	code as i32
}

fn has_wildcards(text: &str) -> bool {
	let mut chars = text.chars();
	while let Some(c) = chars.next() {
		match c {
			'\\' => drop(chars.next()),
			'*' | '?' | '[' => return true,
			_ => {},
		}
	}
	false
}

/// The archives that `wanted` stands for. If there are none, it is taken as a name.
fn find_archives(wanted: &str) -> Vec<String> {
	let mut found = Vec::new();
	if has_wildcards(wanted) {
		let (directory, name) = wanted.split_at(wanted.rfind('/').map_or(0, |at| at + 1));
		let pattern = Pattern::new(name, Style { ignore_case: cfg!(windows), ..Style::default() });
		let entries = fs::read_dir(if directory.is_empty() { "." } else { directory });
		let names = entries.into_iter().flatten().flatten().filter_map(|entry| entry.file_name().into_string().ok());
		let visible = names.filter(|file| !file.starts_with('.') || name.starts_with('.'));
		found.extend(visible.filter(|file| pattern.matches(file)).map(|file| format!("{directory}{file}")));
	}
	if found.is_empty() { vec![wanted.to_owned()] } else { found }
}

/// How many archives ended how.
#[derive(Default)]
struct Tally {
	fine: u32,
	warned: u32,
	failed: u32,
	missing: u32,
	directories: u32,
	worst: Option<Code>,
}

impl Tally {
	fn add(&mut self, outcome: &Outcome) {
		let (count, code) = match outcome {
			Outcome::Done(code @ Code::Fine) => (&mut self.fine, *code),
			Outcome::Done(code @ Code::Warning) => (&mut self.warned, *code),
			Outcome::Done(code) => (&mut self.failed, *code),
			Outcome::Missing => (&mut self.missing, Code::NoArchive),
			Outcome::IsDirectory => (&mut self.directories, Code::Fine),
		};
		*count += 1;
		self.worst = self.worst.max(Some(code));
	}

	fn archives(&self) -> u32 {
		self.fine + self.warned + self.failed
	}

	fn show(&self, console: &mut Console) {
		let ending = |count: u32| plural(count.into());
		if self.fine > 1 || (self.fine == 1 && self.warned + self.failed + self.missing + self.directories > 0) {
			let verb = if self.fine == 1 { " was" } else { "s were" };
			console.tell(format!("{} archive{verb} successfully processed.\n", self.fine));
		}
		for (count, thing, end) in [
			(self.warned, "archive", "had warnings but no fatal errors"),
			(self.failed, "archive", "had fatal errors"),
			(self.missing, "file", "had no zipfile directory"),
		] {
			if count > 0 {
				console.tell(format!("{count} {thing}{} {end}.\n", ending(count)));
			}
		}
		match self.directories {
			0 => {},
			1 => console.tell("1 \"zipfile\" was a directory.\n"),
			count => console.tell(format!("{count} \"zipfiles\" were directories.\n")),
		}
		if self.archives() == 0 {
			console.tell("No zipfiles found.\n");
		}
	}
}

fn work(options: &Options, console: Console) -> (Code, Console) {
	let mut session = Session::new(options, console);
	let mut tally = Tally::default();
	let names = find_archives(&options.archive);
	let stamping = matches!(options.task, Task::Stamp);
	let mut apart = false;
	for name in &names {
		if apart && options.quiet == 0 && !stamping {
			session.console.say("\n");
		}
		let outcome = session.process(name);
		tally.add(&outcome);
		apart = matches!(outcome, Outcome::Done(_));
		if session.console.failed() {
			break;
		}
	}
	if let [name] = names.as_slice()
		&& tally.archives() == 0
	{
		tally = with_ending(&mut session, name, options);
	}
	if has_wildcards(&options.archive) && options.quiet < 3 && !(stamping && options.quiet > 1) {
		let notable = tally.missing + tally.failed + tally.warned > 0 || tally.fine != 1;
		if notable && !(stamping && options.quiet > 0) {
			session.console.tell("\n");
		}
		tally.show(&mut session.console);
	}
	(tally.worst.unwrap_or(Code::Fine), session.console)
}

/// Tries again with the ending that may have been left out.
fn with_ending(session: &mut Session, name: &str, options: &Options) -> Tally {
	let mut tally = Tally::default();
	let first = session.process(&format!("{name}.zip"));
	if matches!(first, Outcome::Done(_)) {
		tally.add(&first);
		return tally;
	}
	tally.directories += u32::from(matches!(first, Outcome::IsDirectory));
	let last = format!("{name}.ZIP");
	let outcome = session.process(&last);
	if matches!(outcome, Outcome::Done(_)) {
		tally.add(&outcome);
		return tally;
	}
	tally.directories += u32::from(matches!(outcome, Outcome::IsDirectory));
	tally.worst = Some(Code::NoArchive);
	if options.quiet < 3 {
		let (command, gap) = if options.mode == Mode::Zipinfo { ("zipinfo", "  ") } else { ("unzip", "") };
		let given = &options.archive;
		session.console.tell(if session.met_other_file {
			format!(
				"{command}:  cannot find zipfile directory in one of {given} or\n        {gap}{given}.zip, and cannot find {last}, period.\n"
			)
		} else {
			format!("{command}:  cannot find or open {given}, {given}.zip or {last}.\n")
		});
	}
	tally
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn wildcards_are_found() {
		for (text, expected) in [("a.zip", false), ("*.zip", true), ("a?", true), ("[ab]", true), ("a\\[b", false)] {
			assert_eq!(has_wildcards(text), expected, "{text}");
		}
	}
}
