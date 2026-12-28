//! Entries from the file system.

use std::{
	ffi::OsStr,
	fs::{self, Metadata},
	io,
	path::Path,
};

use super::{
	entry::{Entry, Kind, Link, Nature},
	platform,
};

/// Which entries of directories to take, and what has to be known about them.
/// Asking the system about every single file is what takes the time.
#[derive(Clone, Copy)]
pub struct Disk {
	pub hidden: bool,
	pub directories_only: bool,
	pub stat: bool,
	pub identity: bool,
}

impl Disk {
	/// What the user named. It may be a link, and may not exist.
	pub fn operand(&self, name: &OsStr) -> Entry {
		let path = Path::new(name);
		let Ok(metadata) = fs::symlink_metadata(path) else {
			return Entry::new(name.to_owned(), 0, 0, Nature { kind: Kind::Missing, mode: 0 });
		};
		let mut entry = Entry::new(name.to_owned(), 0, 0, Nature { kind: platform::kind(metadata.file_type()), mode: 0 });
		self.describe(&mut entry, &metadata);
		self.follow(&mut entry);
		entry
	}

	pub fn list(&self, folder: &Entry) -> io::Result<Vec<Entry>> {
		let mut entries = Vec::new();
		for found in fs::read_dir(&folder.path)? {
			let Ok(found) = found else { continue };
			let name = found.file_name();
			if !self.hidden && name.as_encoded_bytes().starts_with(b".") {
				continue;
			}
			let Ok(file_type) = found.file_type() else { continue };
			let kind = platform::kind(file_type);
			if self.directories_only && !matches!(kind, Kind::Directory | Kind::Link) {
				continue;
			}
			let (path, name_at) = folder.path_of(&name);
			let mut entry = Entry::new(path, name_at, folder.depth + 1, Nature { kind, mode: 0 });
			self.follow(&mut entry);
			if self.directories_only && !entry.leads_to_directory() {
				continue;
			}
			if self.stat && let Ok(metadata) = found.metadata() {
				self.describe(&mut entry, &metadata);
			}
			entries.push(entry);
		}
		Ok(entries)
	}

	fn describe(&self, entry: &mut Entry, metadata: &Metadata) {
		let path = Path::new(&entry.path);
		entry.nature.mode = platform::mode(path, metadata);
		entry.stat = platform::stat(path, metadata, self.identity);
		entry.size = entry.stat.size;
	}

	fn follow(&self, entry: &mut Entry) {
		if entry.nature.kind != Kind::Link {
			return;
		}
		let path = Path::new(&entry.path);
		let leads_to = fs::metadata(path).ok().map(|metadata| Nature {
			kind: platform::kind(metadata.file_type()),
			mode: platform::target_mode(path, &metadata),
		});
		let target = fs::read_link(path).unwrap_or_default();
		entry.link = Some(Link { target: platform::shown_target(target), leads_to });
	}
}
