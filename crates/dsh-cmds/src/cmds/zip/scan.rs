//! Finds what the names on the command line stand for, on disk and in the archive.

use std::{
	collections::{HashMap, HashSet, hash_map},
	fs, io,
	path::{Path, PathBuf},
};

use super::{
	archive::Entry,
	console::{Code, Console, Fault},
	names::{self, Naming},
	options::{Action, Options},
	source::{Kind, Source},
};
use crate::pattern::Pattern;

/// A file that is not in the archive yet.
pub struct New {
	pub name: String,
	pub source: Source,
}

/// An entry of the archive that a name stands for.
#[derive(Default)]
pub struct Mark {
	pub chosen: bool,
	/// The file it was found as.
	pub source: Option<Source>,
}

pub struct Selection {
	/// One for each entry of the archive.
	pub marks: Vec<Mark>,
	pub new: Vec<New>,
}

struct Scanner<'a> {
	options: &'a Options,
	console: &'a mut Console,
	entries: &'a [Entry],
	by_name: HashMap<&'a str, usize>,
	/// Files that would otherwise be packed into themselves.
	own_files: Vec<(PathBuf, u64)>,
	selection: Selection,
}

pub fn scan(options: &Options, entries: &[Entry], console: &mut Console) -> Result<Selection, Fault> {
	let own = [&options.archive, &options.output].into_iter().flatten().filter_map(|path| {
		let size = fs::metadata(path).ok()?.len();
		Some((fs::canonicalize(path).ok()?, size))
	});
	let mut scanner = Scanner {
		options,
		console,
		entries,
		by_name: entries.iter().enumerate().map(|(at, entry)| (entry.name.as_str(), at)).collect(),
		own_files: own.collect(),
		selection: Selection { marks: entries.iter().map(|_| Mark::default()).collect(), new: Vec::new() },
	};
	if options.is_archive_only() {
		scanner.mark_all();
	}
	for operand in &options.operands {
		scanner.operand(&names::with_slashes(operand))?;
	}
	if options.from_here {
		scanner.walk(Path::new("."), ".");
	}
	let mut selection = scanner.selection;
	selection.new = without_repeats(selection.new, options.naming.junk_paths, console)?;
	Ok(selection)
}

impl Scanner<'_> {
	/// Without names, updating and copying concern every entry.
	fn mark_all(&mut self) {
		if matches!(self.options.action, Action::Update | Action::Freshen | Action::Copy) {
			for (mark, entry) in self.selection.marks.iter_mut().zip(self.entries) {
				mark.chosen = self.options.filter.keeps(&entry.name);
			}
		}
	}

	fn operand(&mut self, operand: &str) -> Result<(), Fault> {
		let found = match self.options.action {
			Action::Delete | Action::Copy => self.mark_matching(operand),
			_ => self.walk(Path::new(operand), operand),
		};
		if !found {
			let copying = self.options.action == Action::Copy;
			self.console.warn(&format!("{}: {operand}", if copying { "not in archive" } else { "name not matched" }));
			if self.options.must_match {
				return Err(Fault::io(Code::Open, operand, &io::ErrorKind::NotFound.into()));
			}
		}
		Ok(())
	}

	/// Marks the entry of this name, or else all that match it as a pattern.
	fn mark_matching(&mut self, operand: &str) -> bool {
		let name = names::relative(operand);
		let matching: Vec<usize> = match self.by_name.get(name).or_else(|| self.by_name.get(format!("{name}/").as_str())) {
			Some(&at) => vec![at],
			None => {
				let pattern = Pattern::new(name, self.options.style);
				(0..self.entries.len()).filter(|&at| pattern.matches(&self.entries[at].name)).collect()
			},
		};
		for &at in &matching {
			self.selection.marks[at].chosen = self.options.filter.keeps(&self.entries[at].name);
		}
		!matching.is_empty()
	}

	/// Takes a path with all that is below it. `shown` is the path with `/`.
	fn walk(&mut self, path: &Path, shown: &str) -> bool {
		if shown == "-" {
			self.take(Source::stdin(), "-");
			return true;
		}
		let Ok(source) = Source::find(path, self.options.symlinks) else {
			return self.mark_matching(shown);
		};
		match source.kind {
			Kind::Directory => self.walk_directory(source, path, shown),
			Kind::Fifo if !self.options.fifos => {
				self.console.warn(&format!("ignoring FIFO (Named Pipe) - use -FI to read: {shown}"));
			},
			Kind::Special => self.console.warn(&format!("ignoring special file: {shown}")),
			kind => {
				if kind == Kind::Fifo {
					self.console.warn(&format!("Reading FIFO (Named Pipe): {shown}"));
				}
				self.take(source, shown);
			},
		}
		true
	}

	fn walk_directory(&mut self, source: Source, path: &Path, shown: &str) {
		let here = shown == ".";
		let start = if here { String::new() } else { format!("{}/", shown.trim_end_matches('/')) };
		if self.options.directories && !here {
			self.take(source, &start);
		}
		if !self.options.recurse {
			return;
		}
		let children = fs::read_dir(path).and_then(|entries| {
			let mut names = entries.map(|entry| Ok(entry?.file_name())).collect::<io::Result<Vec<_>>>()?;
			// So that the order does not change between runs.
			names.sort();
			Ok(names)
		});
		let children = match children {
			Ok(children) => children,
			Err(_) => return self.console.warn(&format!("could not open directory: {start}")),
		};
		for child in children {
			let shown = format!("{start}{}", child.to_string_lossy());
			let path = if here { PathBuf::from(child) } else { path.join(child) };
			if !self.walk(&path, &shown) {
				self.console.warn(&format!("name not matched: {shown}"));
			}
		}
	}

	fn take(&mut self, source: Source, shown: &str) {
		let name = self.options.naming.entry(shown);
		if name.is_empty() || !self.options.filter.keeps(&Naming::default().entry(shown)) {
			return;
		}
		#[cfg(windows)]
		if self.options.only_archive_set && !source.has_archive_bit() {
			return;
		}
		if let Some(&at) = self.by_name.get(name.as_str()) {
			self.selection.marks[at] = Mark { chosen: true, source: Some(source) };
		} else if !self.is_own_file(&source) {
			self.selection.new.push(New { name, source });
		}
	}

	fn is_own_file(&self, source: &Source) -> bool {
		let mut candidates = self.own_files.iter().filter(|(_, size)| source.size() == Some(*size)).peekable();
		if source.kind != Kind::File || candidates.peek().is_none() {
			return false;
		}
		fs::canonicalize(&source.path).is_ok_and(|path| candidates.any(|(own, _)| *own == path))
	}
}

/// Drops files that were named twice. Two files of one name cannot be packed.
fn without_repeats(new: Vec<New>, junk_paths: bool, console: &mut Console) -> Result<Vec<New>, Fault> {
	let mut paths = HashSet::new();
	let new: Vec<New> = new.into_iter().filter(|file| paths.insert(file.source.path.clone())).collect();
	let mut names = HashMap::new();
	for file in &new {
		let path = file.source.path.display();
		match names.entry(&file.name) {
			hash_map::Entry::Vacant(place) => {
				place.insert(path);
			},
			hash_map::Entry::Occupied(first) => {
				let indent = " ".repeat(21);
				let hint = if junk_paths { format!("\n{indent}this may be a result of using -j") } else { String::new() };
				console.warn(&format!(
					"  first full name: {}\n{indent} second full name: {path}\n{indent}name in zip file repeated: {}{hint}",
					first.get(),
					file.name
				));
				return Err(Fault::arguments("cannot repeat names in zip file"));
			},
		}
	}
	Ok(new)
}
