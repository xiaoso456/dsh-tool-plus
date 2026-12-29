//! What an entry is called, after all that archives and options have to say about it.

use super::{
	archive::{Entry, Header, Host, UTF8},
	bytes::u32_at,
	charset::{Charsets, Origin},
	console::Console,
	fields::{self, UNICODE_NAME},
};

/// How the user wants to see names.
pub struct Naming {
	pub charsets: Charsets,
	/// Whether names of systems without lower case get it, and with 2 all names.
	pub lowercase: u32,
	/// Characters beyond ASCII become numbers.
	pub escape: bool,
	/// The field with the name in Unicode is not looked at.
	pub ignore_unicode: bool,
}

/// What the directory says about an entry and its header does not.
#[derive(Clone, Copy)]
pub struct Traits {
	origin: Origin,
	pub lowercase: bool,
	/// It is the name of a disk, not of a file.
	pub label: bool,
	/// Whether the directory says that names are UTF-8, which counts for the header too.
	pub utf8: bool,
}

impl Naming {
	pub fn traits(&self, entry: &Entry) -> Traits {
		let label = entry.external & 8 != 0 && matches!(entry.host, Host::FAT | Host::HPFS | Host::NTFS | Host::ATARI);
		let upper = matches!(
			entry.host,
			Host::FAT | Host::CPM | Host::VM_CMS | Host::MVS | Host::TANDEM | Host::TOPS20 | Host::VMS
		);
		Traits {
			origin: Origin { host: entry.host, version: entry.version, local: false },
			lowercase: !label && (self.lowercase > 1 || (self.lowercase == 1 && upper)),
			label,
			utf8: entry.flags & UTF8 != 0,
		}
	}

	pub fn of_entry(&self, entry: &Entry, traits: Traits, console: &mut Console) -> String {
		self.read(&entry.raw_name, &entry.extra, traits, console)
	}

	pub fn of_header(&self, header: &Header, traits: Traits, console: &mut Console) -> String {
		let origin = Origin { local: true, ..traits.origin };
		self.read(&header.raw_name, &header.extra, Traits { origin, ..traits }, console)
	}

	/// A text that comes with an entry and has no other way to say what it is.
	pub fn decode_comment(&self, text: &[u8], traits: Traits) -> String {
		self.decode(text, traits)
	}

	fn decode(&self, text: &[u8], traits: Traits) -> String {
		match str::from_utf8(text) {
			Ok(text) if traits.utf8 => text.to_owned(),
			_ => self.charsets.decode(text, traits.origin),
		}
	}

	fn read(&self, raw: &[u8], extra: &[u8], traits: Traits, console: &mut Console) -> String {
		let raw = raw.split(|byte| *byte == 0).next().unwrap_or_default();
		let unicode = if self.ignore_unicode || traits.utf8 { None } else { unicode_name(raw, extra, console) };
		let mut name = unicode.unwrap_or_else(|| self.decode(raw, traits));
		if self.escape {
			name = escape(&name);
		}
		if traits.lowercase {
			name = name.to_lowercase();
		}
		if traits.label && name.as_bytes().get(8) == Some(&b'.') {
			name.remove(8);
		}
		name
	}
}

/// The name from the field for it, unless the entry got another name since.
fn unicode_name(raw: &[u8], extra: &[u8], console: &mut Console) -> Option<String> {
	let (version, rest) = fields::find(extra, UNICODE_NAME)?.split_first()?;
	if *version > 1 {
		console.tell("\nwarning:  Unicode Path version > 1\n");
		return None;
	}
	let (checksum, name) = rest.split_at_checked(4)?;
	if u32_at(checksum, 0) != crc32fast::hash(raw) {
		console.tell("\nwarning:  Unicode Path checksum invalid\n");
		return None;
	}
	let name = if name.is_empty() { raw } else { name };
	let name = str::from_utf8(name).ok()?;
	Some(name.split('\0').next().unwrap_or_default().to_owned())
}

/// `ä` as `#U00e4`, and what needs more digits as `#L01f600`.
fn escape(name: &str) -> String {
	let mut text = String::with_capacity(name.len());
	for c in name.chars() {
		match u32::from(c) {
			..0x80 => text.push(c),
			number @ ..0x1_0000 => text += &format!("#U{number:04x}"),
			number => text += &format!("#L{number:06x}"),
		}
	}
	text
}

/// Whether the name is that of a directory. Some programs for DOS wrote `\` for `/`.
pub fn is_directory(name: &str, host: Host) -> bool {
	name.ends_with('/') || (host == Host::FAT && !name.contains('/') && name.ends_with('\\'))
}
