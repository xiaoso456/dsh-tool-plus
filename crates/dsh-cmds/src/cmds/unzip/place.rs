//! Where files go: turns names from an archive into paths below the directory to unpack
//! to, and makes the directories on the way.
//!
//! Nothing that comes from an archive leads out of that directory.

use std::{collections::HashSet, fs, io, path::Path};

use super::console::{Code, Console, shown};
use crate::host::strerror;

/// What the command line says about names.
#[derive(Clone, Copy)]
pub struct Rules {
	/// Leave the directories out.
	pub flat: bool,
	/// Names may lead upwards, which the user has to allow.
	pub parents: bool,
	/// Keep control characters.
	pub controls: bool,
	/// Keep the versions that VMS puts behind names, as in `a.txt;1`.
	pub keep_versions: bool,
	/// Create no directories, as nothing new shall come.
	pub existing_only: bool,
}

/// What a name led to.
#[derive(Debug, PartialEq, Eq)]
pub enum Spot {
	File(String),
	/// A directory that was not there before.
	NewDirectory(String),
	/// There is nothing to do for this entry.
	Nothing,
	Failed,
}

pub struct Place {
	rules: Rules,
	/// What all paths start with: nothing, or a directory with `/` at the end.
	root: String,
	/// The directory to unpack to is missing, and must not be made.
	missing: bool,
	/// Directories that were seen, to look at each just once.
	known: HashSet<String>,
	/// Symbolic links that came from an archive. Nothing may go through them.
	links: HashSet<String>,
}

/// A component of a name as a file here can have it.
fn clean(component: &str, rules: Rules) -> String {
	let text: String = component.chars().filter(|c| rules.controls || !c.is_ascii_control()).collect();
	if cfg!(windows) { suit_windows(&text) } else { text }
}

/// Windows has no files with such names, or something else behind them.
fn suit_windows(component: &str) -> String {
	let forbidden = |c: char| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '\\') || c.is_control();
	let mut text = component.replace(forbidden, "_");
	if text.ends_with(['.', ' ']) && text != "." && text != ".." {
		text.pop();
		text.push('_');
	}
	let stem = text.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
	let numbered = |name: &str| {
		let number = stem.strip_prefix(name).unwrap_or_default();
		number.chars().count() == 1 && number.contains(|c| matches!(c, '1'..='9' | '¹' | '²' | '³'))
	};
	let device = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str());
	if device || numbered("COM") || numbered("LPT") {
		text.insert(0, '_');
	}
	text
}

fn without_version(name: &str) -> &str {
	match name.rsplit_once(';') {
		Some((name, version)) if version.bytes().all(|byte| byte.is_ascii_digit()) => name,
		_ => name,
	}
}

/// How long the start of a path is that says where it begins, as in `/a` and `C:/a`.
fn start_length(path: &str) -> usize {
	let drive = if cfg!(windows) && path.as_bytes().get(1) == Some(&b':') { 2 } else { 0 };
	let slashes = path[drive..].len() - path[drive..].trim_start_matches('/').len();
	drive + slashes
}

impl Place {
	pub fn new(rules: Rules) -> Self {
		Self { rules, root: String::new(), missing: false, known: HashSet::new(), links: HashSet::new() }
	}

	/// Sets the directory to unpack to and makes it, but none above it.
	pub fn enter(&mut self, directory: &str, console: &mut Console) -> Result<(), Code> {
		let directory = if cfg!(windows) { directory.replace('\\', "/") } else { directory.to_owned() };
		let trimmed = directory.strip_suffix('/').unwrap_or(&directory);
		if !trimmed.is_empty() && !Path::new(trimmed).is_dir() {
			if self.rules.existing_only {
				self.missing = true;
				return Ok(());
			}
			if let Err(error) = fs::create_dir(trimmed) {
				let (path, reason) = (shown(trimmed), strerror(&error));
				console.tell(format!("checkdir:  cannot create extraction directory: {path}\n           {reason}\n"));
				return Err(Code::Error);
			}
		}
		self.root = if directory.is_empty() { directory } else { format!("{trimmed}/") };
		Ok(())
	}

	/// Remembers that a link was made.
	pub fn note_link(&mut self, path: &str) {
		self.links.insert(path.to_lowercase());
	}

	/// Finds the path for `name` and makes the directories that it needs. `renamed` tells
	/// that the name comes from the user. The code is more than fine if something is odd.
	pub fn find(&mut self, name: &str, renamed: bool, quiet: bool, console: &mut Console) -> (Spot, Code) {
		let mut code = Code::Fine;
		let mut create = renamed || !self.rules.existing_only;
		if self.missing && !renamed {
			return (Spot::Nothing, code);
		}
		// Only the user may name a place outside.
		let start = if renamed { start_length(name) } else { 0 };
		let mut path = if start > 0 { name[..start].to_owned() } else { self.root.clone() };
		let mut rest = &name[start..];
		if self.rules.flat {
			rest = rest.rsplit('/').next().unwrap_or_default();
		}
		let (directories, last) = rest.rsplit_once('/').map_or((None, rest), |(all, last)| (Some(all), last));

		let (mut made, mut climbs) = (false, false);
		for component in directories.into_iter().flat_map(|all| all.split('/')) {
			let component = clean(component, self.rules);
			if component.is_empty() || component == "." {
				continue;
			}
			if component == ".." && !self.rules.parents {
				climbs = true;
				continue;
			}
			path += &component;
			match self.pass(&path, &mut create, name, console) {
				Ok(new) => made |= new,
				Err(spot) => return (spot, code),
			}
			path.push('/');
		}
		if climbs && !quiet {
			console.say(format!("warning:  skipped \"../\" path component(s) in {}\n", shown(name)));
			code = Code::Warning;
		}
		if name.ends_with('/') {
			return (if made { Spot::NewDirectory(path) } else { Spot::Nothing }, code);
		}

		let last = clean(last, self.rules);
		match if self.rules.keep_versions { &last } else { without_version(&last) } {
			"" => {
				console.tell(format!("mapname:  conversion of {} failed\n", shown(name)));
				return (Spot::Failed, code);
			},
			"." => path.push('_'),
			".." => path += "__",
			last => path += last,
		}
		(Spot::File(path), code)
	}

	/// Goes into the directory `path`. Tells whether it had to be made.
	fn pass(&mut self, path: &str, create: &mut bool, name: &str, console: &mut Console) -> Result<bool, Spot> {
		if self.known.contains(path) {
			return Ok(false);
		}
		let there = if self.links.contains(&path.to_lowercase()) { Some(false) } else { fs::metadata(path).ok().map(|data| data.is_dir()) };
		let made = match there {
			Some(true) => false,
			Some(false) => {
				let (path, name) = (shown(path), shown(name));
				console.tell(format!(
					"checkdir error:  {path} exists but is not directory\n                 unable to process {name}.\n"
				));
				return Err(Spot::Failed);
			},
			None if !*create => return Err(Spot::Nothing),
			None => {
				if let Err(error) = fs::create_dir(path) {
					let (path, name, reason) = (shown(path), shown(name), strerror(&error));
					let gap = " ".repeat(17);
					console.tell(format!("checkdir error:  cannot create {path}\n{gap}{reason}\n{gap}unable to process {name}.\n"));
					return Err(Spot::Failed);
				}
				true
			},
		};
		self.known.insert(path.to_owned());
		Ok(made)
	}
}

/// Takes a file away, also if it is marked as read-only, which Windows minds.
pub fn remove(path: &str) -> io::Result<()> {
	#[cfg(windows)]
	if let Ok(data) = fs::symlink_metadata(path) {
		let mut permissions = data.permissions();
		if permissions.readonly() {
			#[expect(clippy::permissions_set_readonly_false, reason = "it only clears the attribute on Windows")]
			permissions.set_readonly(false);
			fs::set_permissions(path, permissions)?;
		}
		// Links to directories are directories there.
		if data.is_symlink() && fs::remove_dir(path).is_ok() {
			return Ok(());
		}
	}
	fs::remove_file(path)
}

#[cfg(test)]
mod tests {
	use super::*;

	const RULES: Rules = Rules { flat: false, parents: false, controls: false, keep_versions: false, existing_only: false };

	fn paths(rules: Rules, names: &[&str]) -> Vec<Spot> {
		let directory = tempfile::tempdir().unwrap();
		let root = directory.path().to_str().unwrap().replace('\\', "/") + "/";
		let mut place = Place::new(rules);
		let mut console = Console::new();
		place.enter(&root, &mut console).unwrap();
		let below = |path: String| path.strip_prefix(&root).unwrap().to_owned();
		let find = |name: &&str| match place.find(name, false, true, &mut console).0 {
			Spot::File(path) => Spot::File(below(path)),
			Spot::NewDirectory(path) => Spot::NewDirectory(below(path)),
			other => other,
		};
		names.iter().map(find).collect()
	}

	#[test]
	fn names_stay_below_the_directory() {
		let cases = [
			("a", "a"),
			("d/a", "d/a"),
			("./d//a", "d/a"),
			("../../a", "a"),
			("d/../../a", "d/a"),
			(".\u{1}./a", "a"),
			("d/..", "d/__"),
			("d/.", "d/_"),
			("a;12", "a"),
			("a;b", "a;b"),
			("b\u{7}\u{1b}c", "bc"),
		];
		let (names, expected): (Vec<_>, Vec<_>) = cases.into_iter().unzip();
		let expected: Vec<_> = expected.into_iter().map(|path| Spot::File(path.to_owned())).collect();
		assert_eq!(paths(RULES, &names), expected);
	}

	#[test]
	fn rules_change_where_files_go() {
		let file = |path: &str| Spot::File(path.to_owned());
		assert_eq!(paths(Rules { flat: true, ..RULES }, &["d/e/a", "d/"]), [file("a"), Spot::Nothing]);
		assert_eq!(paths(Rules { parents: true, ..RULES }, &["d/../a"]), [file("d/../a")]);
		assert_eq!(paths(Rules { keep_versions: true, ..RULES }, &["a;1"]), [file("a;1")]);
		assert_eq!(paths(Rules { existing_only: true, ..RULES }, &["d/a", "a"]), [Spot::Nothing, file("a")]);
		let new = Spot::NewDirectory("d/e/".to_owned());
		assert_eq!(paths(RULES, &["d/e/", "d/e/", "", "../"]), [new, Spot::Nothing, Spot::Failed, Spot::Nothing]);
	}

	#[test]
	fn a_file_is_no_directory() {
		let directory = tempfile::tempdir().unwrap();
		let root = directory.path().to_str().unwrap();
		std::fs::write(directory.path().join("f"), "").unwrap();
		std::fs::create_dir(directory.path().join("l")).unwrap();
		let (mut place, mut console) = (Place::new(RULES), Console::new());
		place.enter(root, &mut console).unwrap();
		assert_eq!(place.find("f/a", false, true, &mut console).0, Spot::Failed);
		let link = place.root.clone() + "L";
		place.note_link(&link);
		assert_eq!(place.find("l/a", false, true, &mut console).0, Spot::Failed);
	}

	#[test]
	fn windows_gets_names_that_it_can_have() {
		for (name, expected) in [
			("a:b?c", "a_b_c"),
			("..\\a", ".._a"),
			("end.", "end_"),
			("end ", "end_"),
			(".. ", ".._"),
			("..", ".."),
			("nul", "_nul"),
			("Con.txt", "_Con.txt"),
			("com1 .txt", "_com1 .txt"),
			("com10", "com10"),
			("lpt²", "_lpt²"),
			("console", "console"),
		] {
			assert_eq!(suit_windows(name), expected, "{name}");
		}
	}
}
