//! What applies to a directory and all below it: the rules of its `.gitignore`
//! and `.info`, and of those above.

use std::{
	env, fs, io,
	path::{Path, PathBuf},
	rc::Rc,
};

use ignore::{
	Match,
	gitignore::{Gitignore, GitignoreBuilder},
};

use super::notes::{self, Notes};

#[derive(Default)]
pub struct Scope {
	above: Option<Rc<Scope>>,
	ignores: Option<Gitignore>,
	notes: Option<Notes>,
	/// `--matchdirs` found a directory, so that everything in it is listed.
	pub matched: bool,
}

/// Which files to look for in directories.
#[derive(Clone, Copy)]
pub struct Sought {
	pub ignores: bool,
	pub notes: bool,
}

impl Scope {
	/// The scope of a directory in this one. All paths are absolute.
	pub fn enter(self: &Rc<Self>, folder: Option<&Path>, sought: Sought, matched: bool) -> Rc<Self> {
		let ignores = folder.filter(|_| sought.ignores).and_then(|folder| ignores(&folder.join(".gitignore"), folder).ok());
		let notes = folder
			.filter(|_| sought.notes)
			.and_then(|folder| Notes::read(&folder.join(notes::FILE_NAME), folder.to_owned()).ok());
		if ignores.is_none() && notes.is_none() && matched == self.matched {
			return Rc::clone(self);
		}
		Rc::new(Self { above: Some(Rc::clone(self)), ignores, notes, matched })
	}

	pub fn with_ignores(self: Rc<Self>, ignores: Gitignore) -> Rc<Self> {
		Rc::new(Self { above: Some(self), ignores: Some(ignores), notes: None, matched: false })
	}

	pub fn with_notes(self: Rc<Self>, notes: Notes) -> Rc<Self> {
		Rc::new(Self { above: Some(self), ignores: None, notes: Some(notes), matched: false })
	}

	fn chain(&self) -> impl Iterator<Item = &Self> {
		std::iter::successors(Some(self), |scope| scope.above.as_deref())
	}

	pub fn ignores(&self, path: &Path, directory: bool) -> bool {
		let verdict = self.chain().filter_map(|scope| scope.ignores.as_ref()).find_map(|rules| match rules.matched(path, directory) {
			Match::None => None,
			Match::Ignore(_) => Some(true),
			Match::Whitelist(_) => Some(false),
		});
		verdict.unwrap_or(false)
	}

	pub fn note(&self, path: &Path, directory: bool) -> Option<Rc<Vec<String>>> {
		self.chain().filter_map(|scope| scope.notes.as_ref()).find_map(|notes| notes.on(path, directory))
	}
}

/// The rules in a file, for what is below `folder`.
pub fn ignores(file: &Path, folder: &Path) -> io::Result<Gitignore> {
	let text = fs::read(file)?;
	let mut rules = GitignoreBuilder::new(folder);
	for line in String::from_utf8_lossy(&text).lines() {
		// Git skips what it cannot read as a pattern, too.
		let _ = rules.add_line(None, line);
	}
	rules.build().map_err(io::Error::other)
}

/// What git itself would have read before it came to `folder`: the rules of the
/// repository, and the `.gitignore` files from its top down to here.
pub fn around(folder: &Path) -> Rc<Scope> {
	let mut above = Vec::new();
	let mut top = None;
	for place in folder.ancestors() {
		if place != folder {
			above.push(place);
		}
		if place.join(".git").exists() {
			top = Some(place);
			break;
		}
	}
	let mut scope = Rc::new(Scope::default());
	let own = env::var_os("GIT_DIR").map(|directory| (PathBuf::from(directory), top.unwrap_or(folder)));
	for (directory, top) in top.map(|top| (top.join(".git"), top)).into_iter().chain(own) {
		if let Ok(rules) = ignores(&directory.join("info/exclude"), top) {
			scope = scope.with_ignores(rules);
		}
	}
	for place in above.into_iter().rev() {
		if let Ok(rules) = ignores(&place.join(".gitignore"), place) {
			scope = scope.with_ignores(rules);
		}
	}
	scope
}
