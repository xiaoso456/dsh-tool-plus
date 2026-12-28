//! Comments on files, from `.info` files and `--infofile`.
//!
//! Such a file has patterns at the start of a line and below them, behind a tab,
//! the lines of the comment. Patterns above the same comment share it. `#` starts
//! a remark.

use std::{
	fs, io,
	path::{Path, PathBuf},
	rc::Rc,
};

use super::pattern::{Pattern, Subject};

pub const FILE_NAME: &str = ".info";

pub struct Notes {
	/// What the patterns are relative to.
	folder: PathBuf,
	rules: Vec<(Vec<Pattern>, Rc<Vec<String>>)>,
}

impl Notes {
	pub fn read(file: &Path, folder: PathBuf) -> io::Result<Self> {
		let text = fs::read(file)?;
		Ok(Self { folder, rules: rules(&String::from_utf8_lossy(&text)) })
	}

	/// The first comment that applies to a path.
	pub fn on(&self, path: &Path, directory: bool) -> Option<Rc<Vec<String>>> {
		let relative = path.strip_prefix(&self.folder).ok()?;
		let subject = Subject::new(relative.as_os_str().as_encoded_bytes(), directory);
		let applies = |(patterns, _): &&(Vec<Pattern>, _)| patterns.iter().any(|pattern| pattern.matches_whole(&subject));
		self.rules.iter().find(applies).map(|(_, note)| Rc::clone(note))
	}
}

fn rules(text: &str) -> Vec<(Vec<Pattern>, Rc<Vec<String>>)> {
	let mut rules = Vec::new();
	let (mut patterns, mut lines) = (Vec::new(), Vec::new());
	for line in text.lines() {
		if let Some(comment) = line.strip_prefix('\t') {
			lines.push(comment.to_owned());
			continue;
		}
		if !lines.is_empty() {
			rules.push((std::mem::take(&mut patterns), Rc::new(std::mem::take(&mut lines))));
		}
		if !line.trim().is_empty() && !line.starts_with('#') {
			patterns.push(Pattern::new(line.trim_start_matches('/'), false));
		}
	}
	if !lines.is_empty() {
		rules.push((patterns, Rc::new(lines)));
	}
	rules
}
