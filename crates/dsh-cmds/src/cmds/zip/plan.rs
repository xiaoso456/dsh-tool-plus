//! Decides what happens to every entry before anything is written.

use super::{
	archive::Entry,
	console::Console,
	options::{Action, Options},
	scan::{Mark, New, Selection},
	source::{Kind, Source},
};

pub enum Fate {
	/// Copied as it is, without a word.
	Stays,
	/// Copied because it was asked for.
	Copied,
	Replaced(Source),
	Deleted,
	/// Left out without a word.
	LeftOut,
}

pub struct Plan {
	/// One for each entry of the archive.
	pub fates: Vec<Fate>,
	pub new: Vec<New>,
	/// Files that are in the archive already, and go as well with `-m`.
	pub up_to_date: Vec<Source>,
	/// How many entries there is something to do for, and their size.
	pub entries: u64,
	pub bytes: u64,
	/// The archive has exactly the files that it should have.
	pub is_current: bool,
}

impl Plan {
	pub fn changes(&self) -> bool {
		self.entries > 0
	}

	pub fn new(options: &Options, entries: &[Entry], selection: Selection, console: &mut Console) -> Self {
		let mut plan =
			Self { fates: Vec::with_capacity(entries.len()), new: Vec::new(), up_to_date: Vec::new(), entries: 0, bytes: 0, is_current: true };
		for (entry, mark) in entries.iter().zip(selection.marks) {
			let fate = plan.decide(options, entry, mark, console);
			plan.is_current &= matches!(fate, Fate::Stays);
			plan.fates.push(fate);
		}
		if !matches!(options.action, Action::Delete | Action::Copy | Action::Freshen) {
			plan.new = selection.new.into_iter().filter(|file| options.in_range(file.source.changed.dos)).collect();
		}
		plan.is_current &= plan.new.is_empty();
		for file in &plan.new {
			plan.entries += 1;
			plan.bytes += file.source.size().unwrap_or(0);
		}
		plan
	}

	fn decide(&mut self, options: &Options, entry: &Entry, mark: Mark, console: &mut Console) -> Fate {
		let untouched = if options.difference || options.action == Action::Copy {
			Fate::LeftOut
		} else if options.sync {
			Fate::Deleted
		} else {
			Fate::Stays
		};
		if !mark.chosen {
			return untouched;
		}
		if matches!(options.action, Action::Delete | Action::Copy) {
			if !options.in_range(entry.time()) {
				return untouched;
			}
			self.entries += 1;
			self.bytes += entry.packed;
			return if options.action == Action::Delete { Fate::Deleted } else { Fate::Copied };
		}

		// It may have been found in the archive only.
		let source = mark.source.or_else(|| Source::find(entry.name.as_ref(), options.symlinks).ok());
		let source = source.filter(|source| options.in_range(source.changed.dos));
		let only_newer = matches!(options.action, Action::Update | Action::Freshen);
		let source = match source {
			Some(source) if !only_newer || entry.is_older_than(&source.changed) => source,
			other => {
				if options.verbose > 0 {
					let state = if other.is_some() { "up to date" } else { "missing or early" };
					console.line(&format!("zip diagnostic: {} {state}", entry.name));
				}
				self.up_to_date.extend(other);
				return untouched;
			},
		};
		let same_size = source.size() == Some(entry.size) || (entry.is_directory() && source.kind == Kind::Directory);
		let unchanged = same_size && source.changed.dos == entry.dos;
		if unchanged && options.difference {
			return Fate::LeftOut;
		}
		if unchanged && options.sync {
			return Fate::Stays;
		}
		self.entries += 1;
		self.bytes += source.size().unwrap_or(0);
		Fate::Replaced(source)
	}
}
