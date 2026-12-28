//! One line of the tree: a file or directory and what was found in it.

use std::{ffi::OsString, fmt, rc::Rc};

use jiff::Timestamp;

use super::scope::Scope;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[cfg_attr(windows, expect(dead_code, reason = "not all are known there"))]
pub enum Kind {
	Directory,
	File,
	Link,
	Fifo,
	Socket,
	Block,
	Character,
	/// There is nothing under that name.
	Missing,
}

/// What something is, and its permission bits if they were asked for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Nature {
	pub kind: Kind,
	pub mode: u32,
}

#[derive(Clone, Default)]
pub struct Stat {
	pub inode: u64,
	pub device: u64,
	pub user: u32,
	pub group: u32,
	pub size: u64,
	pub modified: Timestamp,
	pub changed: Timestamp,
}

pub struct Link {
	pub target: OsString,
	/// Unknown for a link that leads nowhere.
	pub leads_to: Option<Nature>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Trouble {
	Unreadable,
	Recursive,
	TooMany(usize),
}

impl fmt::Display for Trouble {
	fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
		match self {
			Self::Unreadable => f.write_str("error opening dir"),
			Self::Recursive => f.write_str("recursive, not followed"),
			Self::TooMany(count) => write!(f, "{count} entries exceeds filelimit, not opening dir"),
		}
	}
}

pub enum Contents {
	/// Not a directory, or one that is not to be entered.
	Unread,
	Listed(Vec<Entry>),
	Trouble(Trouble),
}

pub struct Entry {
	/// From the operand on, with slashes between the names.
	pub path: OsString,
	/// Where in `path` the name starts that is shown.
	pub name_at: usize,
	/// Levels below the operand.
	pub depth: usize,
	pub nature: Nature,
	pub link: Option<Link>,
	pub stat: Stat,
	/// Of the file, or with --du of all that is listed below it too.
	pub size: u64,
	pub contents: Contents,
	/// The rules that hold where it was found.
	pub scope: Rc<Scope>,
	pub note: Option<Rc<Vec<String>>>,
	/// Directories that --condense put into this line.
	pub condensed: u64,
}

impl Entry {
	pub fn new(path: OsString, name_at: usize, depth: usize, nature: Nature) -> Self {
		Self {
			path,
			name_at,
			depth,
			nature,
			link: None,
			stat: Stat::default(),
			size: 0,
			contents: Contents::Unread,
			scope: Rc::default(),
			note: None,
			condensed: 0,
		}
	}

	/// The path of something in this directory, and where its name starts.
	pub fn path_of(&self, name: &std::ffi::OsStr) -> (OsString, usize) {
		let folder = self.path_without_slash().len();
		let mut path = OsString::with_capacity(folder + 1 + name.len());
		path.push(&self.path);
		if folder < self.path.len() {
			path = cut(path, folder);
		}
		path.push("/");
		path.push(name);
		(path, folder + 1)
	}

	pub fn name(&self) -> &[u8] {
		&self.path.as_encoded_bytes()[self.name_at..]
	}

	pub fn path_without_slash(&self) -> &[u8] {
		let mut path = self.path.as_encoded_bytes();
		while let [rest @ .., last] = path
			&& std::path::is_separator(char::from(*last))
		{
			path = rest;
		}
		path
	}

	pub fn is_directory(&self) -> bool {
		self.nature.kind == Kind::Directory
	}

	pub fn leads_to_directory(&self) -> bool {
		self.is_directory()
			|| self.link.as_ref().and_then(|link| link.leads_to).is_some_and(|nature| nature.kind == Kind::Directory)
	}

	pub fn children(&self) -> &[Entry] {
		match &self.contents {
			Contents::Listed(children) => children,
			_ => &[],
		}
	}

	pub fn trouble(&self) -> Option<Trouble> {
		match self.contents {
			Contents::Trouble(trouble) => Some(trouble),
			_ => None,
		}
	}

	/// Take the place of the only thing in this directory, a directory too.
	pub fn condense(&mut self, child: Self) {
		self.path = child.path;
		self.depth = child.depth;
		self.contents = child.contents;
		self.scope = child.scope;
		self.condensed += 1 + child.condensed;
	}
}

/// The path without the slashes at its end.
fn cut(path: OsString, length: usize) -> OsString {
	let mut bytes = path.into_encoded_bytes();
	bytes.truncate(length);
	// SAFETY: these are the bytes of an `OsString`, cut in front of an ASCII character.
	unsafe { OsString::from_encoded_bytes_unchecked(bytes) }
}
