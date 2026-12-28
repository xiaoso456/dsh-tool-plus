//! How a path is called in an archive, and how an archive is called on disk.

use std::borrow::Cow;

#[derive(Clone, Copy, Default)]
pub struct Naming {
	/// Only the last component (`-j`).
	pub junk_paths: bool,
	/// Names of 8 and 3 capital letters (`-k`).
	pub dos: bool,
	/// Only ASCII, with `#U` and the code for everything else (`-UN=escape`).
	pub escape: bool,
}

/// Paths with `/` on every system.
pub fn with_slashes(path: &str) -> Cow<'_, str> {
	if cfg!(windows) && path.contains('\\') { Cow::Owned(path.replace('\\', "/")) } else { Cow::Borrowed(path) }
}

/// A path without what would lead out of the place an archive is unpacked in:
/// the root, the drive, the host. Also without `./`.
pub fn relative(path: &str) -> &str {
	let mut rest = path;
	if let Some(share) = path.strip_prefix("//").filter(|rest| !rest.is_empty() && !rest.starts_with('/')) {
		rest = share.splitn(3, '/').nth(2).unwrap_or("");
	} else if cfg!(windows) && path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic() {
		rest = &path[2..];
	}
	rest = rest.trim_start_matches('/');
	while let Some(shorter) = rest.strip_prefix("./") {
		rest = shorter;
	}
	rest
}

impl Naming {
	/// The name of an entry. Empty if there is nothing to store it as.
	pub fn entry(self, path: &str) -> String {
		let mut name = relative(path);
		if self.junk_paths {
			name = name.rsplit('/').next().unwrap_or(name);
		}
		let name = if self.dos { dos_name(name) } else { name.to_owned() };
		if self.escape { escape(&name) } else { name }
	}
}

fn dos_name(name: &str) -> String {
	let short = |component: &str| {
		let kept: String = component.chars().filter(|c| !" :\"*+,;<=>?[]|".contains(*c)).collect();
		let kept = kept.trim_start_matches('.');
		let (stem, extension) = kept.split_once('.').unwrap_or((kept, ""));
		let extension = extension.split('.').next().unwrap_or("");
		let part = |text: &str, length: usize| text.chars().take(length).flat_map(char::to_uppercase).collect::<String>();
		let dot = if kept.contains('.') { "." } else { "" };
		format!("{}{dot}{}", part(stem, 8), part(extension, 3))
	};
	name.split('/').map(short).collect::<Vec<_>>().join("/")
}

fn escape(name: &str) -> String {
	let mut text = String::with_capacity(name.len());
	for c in name.chars() {
		match u32::from(c) {
			0..=0x7f => text.push(c),
			code @ 0x80..=0xffff => text.push_str(&format!("#U{code:04x}")),
			code => text.push_str(&format!("#L{code:06x}")),
		}
	}
	text
}

/// The archive that an operand means: `.zip` is left out more often than not.
pub fn archive(operand: &str, as_written: bool) -> String {
	let path = with_slashes(operand).into_owned();
	let file_name = path.rsplit('/').next().unwrap_or(&path);
	if as_written || file_name.contains('.') { path } else { path + ".zip" }
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn entries_stay_below_the_place_of_unpacking() {
		let cases = [
			("a", "a"),
			("./a", "a"),
			("././dir/", "dir/"),
			("../a", "../a"),
			("/etc/hosts", "etc/hosts"),
			("//host/share/dir/a", "dir/a"),
			("//host", ""),
			("///a", "a"),
		];
		for (path, name) in cases {
			assert_eq!(Naming::default().entry(path), name, "{path}");
		}
		#[cfg(windows)]
		assert_eq!(relative("C:/Users/a"), "Users/a");
	}

	#[test]
	fn names_are_changed_as_asked() {
		let junk = Naming { junk_paths: true, ..Naming::default() };
		let dos = Naming { dos: true, ..Naming::default() };
		let escape = Naming { escape: true, ..Naming::default() };
		let cases = [
			(junk, "dir/sub/a.txt", "a.txt"),
			(junk, "dir/sub/", ""),
			(dos, "dir/.hid", "DIR/HID"),
			(dos, "Long name.with.dots", "LONGNAME.WIT"),
			(dos, "dir/sub/d.c", "DIR/SUB/D.C"),
			(escape, "é中😀", "#U00e9#U4e2d#L01f600"),
		];
		for (naming, path, name) in cases {
			assert_eq!(naming.entry(path), name, "{path}");
		}
	}

	#[test]
	fn archives_get_their_extension() {
		for (operand, path) in [("x", "x.zip"), ("x.foo", "x.foo"), ("a.b/x", "a.b/x.zip"), ("../x", "../x.zip")] {
			assert_eq!(archive(operand, false), path);
		}
		assert_eq!(archive("sfx", true), "sfx");
	}
}
