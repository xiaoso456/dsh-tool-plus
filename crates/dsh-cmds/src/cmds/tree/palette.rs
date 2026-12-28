//! The colours of names, by `LS_COLORS`.

use std::{collections::HashMap, env};

use super::entry::{Kind, Nature};

/// For those who have not set any.
const USUAL: &str = "no=00:fi=00:di=01;34:ln=01;36:pi=40;33:so=01;35:bd=40;33;01:cd=40;33;01:or=40;31;01:ex=01;32:\
*.bat=01;32:*.btm=01;32:*.cmd=01;32:*.com=01;32:*.exe=01;32:\
*.arj=01;31:*.bz2=01;31:*.deb=01;31:*.gz=01;31:*.lzh=01;31:*.rpm=01;31:*.tar=01;31:*.taz=01;31:*.tbz=01;31:\
*.tbz2=01;31:*.tgz=01;31:*.z=01;31:*.zip=01;31:*.zoo=01;31:\
*.bmp=01;35:*.flac=01;35:*.gif=01;35:*.jpeg=01;35:*.jpg=01;35:*.mov=01;35:*.mp3=01;35:*.mpg=01;35:*.ogg=01;35:\
*.tif=01;35:*.wav=01;35";

#[derive(Default)]
pub struct Palette {
	/// By the two letters of a kind of file.
	kinds: HashMap<String, String>,
	/// By the end of the name; the last one that fits counts.
	endings: Vec<(String, String)>,
	/// Whether endings are those of names in capitals, too.
	ignore_case: bool,
}

impl Palette {
	pub fn from_environment() -> Self {
		let set = |name| env::var(name).ok().filter(|value| !value.is_empty());
		match set("TREE_COLORS").or_else(|| set("LS_COLORS")) {
			Some(colors) => Self::new(&colors, false),
			None => Self::new(USUAL, true),
		}
	}

	fn new(colors: &str, ignore_case: bool) -> Self {
		let mut palette = Self { ignore_case, ..Self::default() };
		for (what, code) in colors.split(':').filter_map(|part| part.split_once('=')) {
			match what.strip_prefix('*') {
				Some(ending) => palette.endings.push((ending.to_owned(), code.to_owned())),
				None => _ = palette.kinds.insert(what.to_owned(), code.to_owned()),
			}
		}
		palette
	}

	fn kind(&self, letters: &str) -> Option<&str> {
		self.kinds.get(letters).map(String::as_str).filter(|code| !code.is_empty())
	}

	/// The colour of a link that leads somewhere or, with `None`, nowhere.
	pub fn of_link(&self, name: &[u8], leads_to: Option<Nature>) -> Option<&str> {
		if leads_to.is_none() && let Some(code) = self.kind("or") {
			return Some(code);
		}
		match self.kind("ln") {
			Some("target") => leads_to.and_then(|nature| self.of(name, nature)),
			code => code,
		}
	}

	/// The colour of the target of a link that leads nowhere.
	pub fn of_nothing(&self) -> Option<&str> {
		self.kind("mi").or_else(|| self.kind("no"))
	}

	pub fn of(&self, name: &[u8], nature: Nature) -> Option<&str> {
		let has = |bits| nature.mode & bits == bits;
		let special = |bits, letters| if has(bits) { self.kind(letters) } else { None };
		match nature.kind {
			Kind::Directory => {
				special(0o1002, "tw").or_else(|| special(0o002, "ow")).or_else(|| special(0o1000, "st")).or_else(|| self.kind("di"))
			},
			Kind::Link => self.kind("ln"),
			Kind::Fifo => self.kind("pi"),
			Kind::Socket => self.kind("so"),
			Kind::Block => self.kind("bd"),
			Kind::Character => self.kind("cd"),
			Kind::Missing => None,
			Kind::File => {
				let runs = if nature.mode & 0o111 != 0 { self.kind("ex") } else { None };
				let special = special(0o4000, "su").or_else(|| special(0o2000, "sg"));
				special.or(runs).or_else(|| self.of_ending(name)).or_else(|| self.kind("fi"))
			},
		}
	}

	fn of_ending(&self, name: &[u8]) -> Option<&str> {
		let fits = |ending: &str| {
			let end = name.len().checked_sub(ending.len()).map(|start| &name[start..]);
			end.is_some_and(|end| end == ending.as_bytes() || (self.ignore_case && end.eq_ignore_ascii_case(ending.as_bytes())))
		};
		self.endings.iter().rev().find(|(ending, _)| fits(ending)).map(|(_, code)| code.as_str())
	}

	/// Writes something in a colour.
	pub fn paint(&self, code: Option<&str>, out: &mut Vec<u8>, write: impl FnOnce(&mut Vec<u8>)) {
		let Some(code) = code else { return write(out) };
		let part = |letters: &str, usual: &'static str| self.kinds.get(letters).cloned().unwrap_or_else(|| usual.to_owned());
		let (left, right) = (part("lc", "\u{1b}["), part("rc", "m"));
		out.extend(format!("{left}{code}{right}").bytes());
		write(out);
		match self.kinds.get("ec") {
			Some(end) => out.extend_from_slice(end.as_bytes()),
			None => out.extend(format!("{left}{}{right}", part("rs", "0")).bytes()),
		}
	}
}
