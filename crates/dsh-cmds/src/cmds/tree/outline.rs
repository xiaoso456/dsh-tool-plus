//! Entries from a text, for `--fromfile` and `--fromtabfile`.

use std::{
	collections::HashMap,
	ffi::OsString,
	io::{self, BufRead},
	mem,
};

use super::entry::{Entry, Kind, Link, Nature};

const FOLDER: Nature = Nature { kind: Kind::Directory, mode: 0 };
const FILE: Nature = Nature { kind: Kind::File, mode: 0 };
const LINK: Nature = Nature { kind: Kind::Link, mode: 0 };

/// What is below each directory, by its path.
#[derive(Default)]
pub struct Outline {
	/// Whether names that start with a dot are listed.
	pub hidden: bool,
	folders: HashMap<OsString, Vec<Entry>>,
	/// Where each path is among those of its directory.
	places: HashMap<OsString, usize>,
}

/// A line that is further in than the line above allows.
pub struct Orphan {
	pub name: String,
	pub line: usize,
}

impl Outline {
	/// A path on each line, as `find` prints them. With `links`, `name -> target`
	/// is a link.
	pub fn from_paths(text: impl BufRead, root: &Entry, links: bool) -> io::Result<Self> {
		let mut outline = Self::default();
		for line in text.split(b'\n') {
			let line = line?;
			let line = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line));
			let (path, target) = match line.split_once(" -> ").filter(|_| links) {
				Some((path, target)) => (path, Some(target)),
				None => (&*line, None),
			};
			let names = path.split('/').filter(|name| !matches!(*name, "" | "."));
			let mut names: Vec<_> = names.collect();
			let whole = names.len();
			// What is outside is not part of the tree.
			names.truncate(names.iter().position(|name| *name == "..").unwrap_or(whole));
			let mut folder = None;
			for (index, name) in names.iter().enumerate() {
				let last = index + 1 == whole && !path.ends_with('/');
				let nature = if last { target.map_or(FILE, |_| LINK) } else { FOLDER };
				let above = folder.as_ref().unwrap_or(root);
				let mut entry = outline.add(above, name, nature);
				if last && let Some(target) = target {
					outline.entry(above, &entry).link = Some(Link { target: target.into(), leads_to: None });
				}
				entry.nature = FOLDER;
				folder = Some(entry);
			}
		}
		Ok(outline)
	}

	/// A name on each line, behind as many tabs as there are directories above it.
	pub fn from_tabs(text: impl BufRead, root: &Entry, mut orphan: impl FnMut(Orphan)) -> io::Result<Self> {
		let mut outline = Self::default();
		let mut above: Vec<Entry> = Vec::new();
		for (index, line) in text.split(b'\n').enumerate() {
			let line = line?;
			let line = String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(&line));
			let name = line.trim_start_matches('\t');
			let depth = line.len() - name.len();
			if name.is_empty() {
				continue;
			}
			if depth > above.len() {
				orphan(Orphan { name: name.to_owned(), line: index + 1 });
				continue;
			}
			above.truncate(depth);
			if let [.., folder, parent] = &above[..] {
				outline.entry(folder, parent).nature = FOLDER;
			} else if let [parent] = &above[..] {
				outline.entry(root, parent).nature = FOLDER;
			}
			let entry = outline.add(above.last().unwrap_or(root), name, FILE);
			above.push(entry);
		}
		Ok(outline)
	}

	pub fn is_empty(&self) -> bool {
		self.folders.is_empty()
	}

	/// Hands over what is in a directory.
	pub fn list(&mut self, folder: &Entry) -> Vec<Entry> {
		self.folders.get_mut(&folder.path).map(mem::take).unwrap_or_default()
	}

	/// Puts a name into a directory unless it is there. Something that turns out
	/// to have files in it becomes a directory. Returns a copy to go on from.
	fn add(&mut self, folder: &Entry, name: &str, nature: Nature) -> Entry {
		let (path, name_at) = folder.path_of(name.as_ref());
		let make = || Entry::new(path.clone(), name_at, folder.depth + 1, nature);
		let entries = self.folders.entry(folder.path.clone()).or_default();
		let place = *self.places.entry(path.clone()).or_insert_with(|| {
			entries.push(make());
			entries.len() - 1
		});
		if nature == FOLDER {
			entries[place].nature = FOLDER;
		}
		make()
	}

	fn entry(&mut self, folder: &Entry, entry: &Entry) -> &mut Entry {
		let place = self.places[&entry.path];
		&mut self.folders.get_mut(&folder.path).expect("the directory of a known path")[place]
	}
}
