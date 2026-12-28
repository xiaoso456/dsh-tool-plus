//! Links that a terminal can open, OSC 8.

use std::path::Path;

use super::platform;

pub struct Hyperlinks {
	/// All of an address in front of the path.
	start: String,
}

impl Hyperlinks {
	pub fn new(scheme: Option<&str>, authority: Option<&str>) -> Self {
		let scheme = match scheme {
			Some(scheme) if scheme.contains(':') => scheme.to_owned(),
			Some(scheme) => format!("{scheme}://"),
			None => "file://".to_owned(),
		};
		let authority = match authority {
			Some(".") => String::new(),
			Some(authority) => authority.to_owned(),
			None => platform::host_name().unwrap_or_default(),
		};
		Self { start: format!("{scheme}{authority}") }
	}

	pub fn wrap(&self, path: &Path, directory: bool, out: &mut Vec<u8>, write: impl FnOnce(&mut Vec<u8>)) {
		let path = path.to_string_lossy();
		let path = if cfg!(windows) { format!("/{}", path.replace('\\', "/")) } else { path.into_owned() };
		let end = if directory && !path.ends_with('/') { "/" } else { "" };
		out.extend(format!("\u{1b}]8;;{}{}{end}\u{1b}\\", self.start, encoded(path.as_bytes())).bytes());
		write(out);
		out.extend(b"\x1b]8;;\x1b\\");
	}
}

/// A path as it stands in an address.
pub fn encoded(path: &[u8]) -> String {
	let mut text = String::with_capacity(path.len());
	for byte in path {
		match byte {
			b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'-' | b'.' | b'_' | b'~' => text.push(char::from(*byte)),
			b':' if cfg!(windows) => text.push(':'),
			_ => text.push_str(&format!("%{byte:02X}")),
		}
	}
	text
}
