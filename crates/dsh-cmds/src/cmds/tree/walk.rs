//! Goes through the tree: decides what is entered, listed and left out.

use std::{
	collections::HashSet,
	ffi::OsStr,
	fs, io,
	path::{Path, PathBuf},
	rc::Rc,
};

use super::{
	disk::Disk,
	entry::{Contents, Entry, Trouble},
	order::{Key, Order},
	outline::Outline,
	pattern::{Pattern, Subject},
	platform::{self, Identity},
	scope::{self, Scope, Sought},
};

#[derive(Default)]
pub struct Choice {
	/// `-P`; empty for all files.
	pub include: Vec<Pattern>,
	/// `-I`
	pub exclude: Vec<Pattern>,
	/// `--matchdirs`
	pub include_directories: bool,
	pub directories_only: bool,
	pub follow: bool,
	pub one_file_system: bool,
	pub depth: Option<usize>,
	pub file_limit: Option<usize>,
	pub prune: bool,
	pub condense: bool,
	/// `--du`
	pub sum: bool,
	/// Names that are never listed.
	pub skip: Option<&'static str>,
}

pub enum Source {
	Disk(Disk),
	Outline(Outline),
}

/// Rules that hold in all directories.
pub struct Rules {
	pub sought: Sought,
	/// `--gitfile`
	pub ignores: Vec<PathBuf>,
	/// `--infofile`
	pub notes: Option<PathBuf>,
}

impl Rules {
	pub fn any(&self) -> bool {
		self.sought.ignores || self.sought.notes || !self.ignores.is_empty() || self.notes.is_some()
	}

	fn around(&self, folder: &Path) -> io::Result<Rc<Scope>> {
		let mut scope = if self.sought.ignores { scope::around(folder) } else { Rc::default() };
		for file in &self.ignores {
			scope = scope.with_ignores(scope::ignores(file, folder)?);
		}
		if let Some(file) = &self.notes {
			let folder = absolute(file.parent().unwrap_or(Path::new("")).as_os_str());
			scope = scope.with_notes(super::notes::Notes::read(file, folder)?);
		}
		Ok(scope)
	}
}

pub struct Walker<'o> {
	choice: &'o Choice,
	order: Order,
	source: Source,
	sought: Sought,
	/// Where the operand is, and the length it has in paths, if that matters.
	place: Option<(PathBuf, usize)>,
	device: u64,
	entered: HashSet<Identity>,
}

impl<'o> Walker<'o> {
	pub fn new(choice: &'o Choice, order: Order, source: Source, sought: Sought) -> Self {
		Self { choice, order, source, sought, place: None, device: 0, entered: HashSet::new() }
	}

	/// Whether directories have to be read to the bottom before they are shown.
	fn reads_ahead(&self) -> bool {
		self.choice.sum || self.choice.prune
	}

	/// Start at an operand. `located` if anything needs absolute paths.
	pub fn start(&mut self, root: &mut Entry, rules: &Rules, located: bool) -> io::Result<()> {
		self.device = root.stat.device;
		if located {
			let place = absolute(&root.path);
			root.scope = rules.around(&place)?;
			self.place = Some((place, root.path_without_slash().len()));
		}
		self.open(root);
		Ok(())
	}

	/// The absolute path of an entry, if absolute paths matter.
	pub fn absolute(&self, entry: &Entry) -> Option<PathBuf> {
		let (place, length) = self.place.as_ref()?;
		let below = String::from_utf8_lossy(entry.path.as_encoded_bytes().get(*length..).unwrap_or_default());
		Some(place.join(below.trim_start_matches(std::path::is_separator)))
	}

	/// Read a directory if it is one that is entered.
	pub fn open(&mut self, entry: &mut Entry) {
		if !matches!(entry.contents, Contents::Unread) || !self.enters(entry) {
			return;
		}
		entry.contents = match self.list(entry) {
			Ok(entries) => Contents::Listed(entries),
			Err(trouble) => Contents::Trouble(trouble),
		};
		if self.reads_ahead() {
			self.open_all_below(entry);
		}
		if self.choice.condense && entry.depth > 0 {
			self.condense(entry);
		}
	}

	/// Whether an entry is a directory that is only not entered because of `-L`.
	pub fn stops_at(&self, entry: &Entry) -> bool {
		matches!(entry.contents, Contents::Unread) && self.is_folder(entry) && Some(entry.depth) == self.choice.depth
	}

	fn is_folder(&self, entry: &Entry) -> bool {
		entry.depth == 0 || entry.is_directory() || (self.choice.follow && entry.leads_to_directory())
	}

	fn enters(&self, entry: &Entry) -> bool {
		self.is_folder(entry)
			&& self.choice.depth.is_none_or(|depth| entry.depth < depth)
			&& !(self.choice.one_file_system && entry.stat.device != self.device)
	}

	fn list(&mut self, folder: &Entry) -> Result<Vec<Entry>, Trouble> {
		if self.choice.follow
			&& matches!(self.source, Source::Disk(_))
			&& let Some(identity) = platform::identity(Path::new(&folder.path))
		{
			let new = self.entered.insert(identity);
			if !new && folder.depth > 0 && !folder.is_directory() {
				return Err(Trouble::Recursive);
			}
		}
		let mut entries = match &mut self.source {
			Source::Disk(disk) => disk.list(folder).map_err(|_| Trouble::Unreadable)?,
			Source::Outline(outline) if outline.is_empty() => return Err(Trouble::Unreadable),
			Source::Outline(outline) => outline.list(folder),
		};
		let scope = self.scope_in(folder);
		entries.retain_mut(|entry| {
			entry.scope = Rc::clone(&scope);
			self.lists(entry)
		});
		match self.choice.file_limit {
			Some(limit) if entries.len() > limit => return Err(Trouble::TooMany(entries.len())),
			_ => {},
		}
		self.order.sort(&mut entries);
		Ok(entries)
	}

	fn scope_in(&self, folder: &Entry) -> Rc<Scope> {
		let matched = folder.scope.matched || self.is_matched_folder(folder);
		let place = self.absolute(folder).filter(|_| matches!(self.source, Source::Disk(_)));
		folder.scope.enter(place.as_deref(), self.sought, matched)
	}

	fn is_matched_folder(&self, folder: &Entry) -> bool {
		if !self.choice.include_directories || self.choice.include.is_empty() {
			return false;
		}
		let subject = Subject::new(folder.path.as_encoded_bytes(), true);
		self.choice.include.iter().any(|pattern| pattern.matches_end(&subject))
	}

	/// Whether an entry is listed. Fills in the comment on it, too.
	fn lists(&self, entry: &mut Entry) -> bool {
		let name = entry.name();
		if (!self.hidden() && name.starts_with(b".")) || self.choice.skip.is_some_and(|skipped| name == skipped.as_bytes()) {
			return false;
		}
		let folder = self.is_folder(entry) || (self.choice.directories_only && entry.leads_to_directory());
		if self.choice.directories_only && !folder {
			return false;
		}
		if !self.choice.include.is_empty() || !self.choice.exclude.is_empty() {
			let subject = Subject::new(entry.path.as_encoded_bytes(), folder);
			let among = |patterns: &[Pattern]| patterns.iter().any(|pattern| pattern.matches_end(&subject));
			let wanted = self.choice.include.is_empty() || folder || entry.scope.matched || among(&self.choice.include);
			if !wanted || among(&self.choice.exclude) {
				return false;
			}
		}
		if let Some(path) = self.absolute(entry) {
			if entry.scope.ignores(&path, entry.is_directory()) {
				return false;
			}
			entry.note = entry.scope.note(&path, folder);
		}
		true
	}

	/// Files read from disk have been asked for by their names already.
	fn hidden(&self) -> bool {
		match &self.source {
			Source::Disk(_) => true,
			Source::Outline(outline) => outline.hidden,
		}
	}

	fn open_all_below(&mut self, entry: &mut Entry) {
		let Contents::Listed(children) = &mut entry.contents else { return };
		for child in &mut *children {
			self.open(child);
		}
		if self.choice.prune && !self.choice.directories_only {
			children.retain(|child| self.stays(child));
		}
		if self.choice.sum {
			entry.size += children.iter().map(|child| child.size).sum::<u64>();
			if self.order.key == Key::Size {
				self.order.sort(children);
			}
		}
	}

	/// Whether `--prune` leaves something: files, and directories with something
	/// in them or something to tell.
	fn stays(&self, entry: &Entry) -> bool {
		!entry.leads_to_directory()
			|| !entry.children().is_empty()
			|| matches!(entry.trouble(), Some(Trouble::Unreadable | Trouble::TooMany(_)))
			|| self.is_matched_folder(entry)
	}

	/// Go down as long as there is nothing but one directory.
	fn condense(&mut self, entry: &mut Entry) {
		while let Contents::Listed(children) = &mut entry.contents
			&& let [child] = &children[..]
			&& child.is_directory()
			&& let Some(mut child) = children.pop()
		{
			self.open(&mut child);
			entry.condense(child);
		}
	}
}

/// Where a path is, without links and without what Windows puts before it.
fn absolute(path: &OsStr) -> PathBuf {
	let path = if path.is_empty() { OsStr::new(".") } else { path };
	let real = fs::canonicalize(path).or_else(|_| std::path::absolute(path)).unwrap_or_else(|_| path.into());
	if cfg!(windows) && let Some(plain) = real.to_str().and_then(|real| real.strip_prefix(r"\\?\")) && plain.as_bytes().get(1) == Some(&b':') {
		return plain.into();
	}
	real
}
