//! What entries say about the kind and the permissions of a file, which depends on the
//! system they were made on.

use super::{
	archive::{Entry, Host},
	fields::{self, Permissions},
};

const KIND: u32 = 0o170_000;
const LINK: u32 = 0o120_000;
const DOS_READ_ONLY: u32 = 1;
const DOS_LABEL: u32 = 8;
const DOS_DIRECTORY: u32 = 16;

/// What a file gets when it is unpacked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attributes {
	/// With the bits for the kind of the file, if they are known.
	pub mode: u32,
	/// Its data is where a symbolic link leads.
	pub link: bool,
}

/// `mask` are the permissions that nobody gets by default.
pub fn read(entry: &Entry, name: &str, mask: u32) -> Attributes {
	let high = entry.external >> 16;
	let mut mode = 0;
	match entry.host {
		Host::AMIGA => {
			let bits = entry.external >> 17 & 7;
			return Attributes { mode: (bits << 6 | bits << 3 | bits) & !mask, link: false };
		},
		Host::UNIX | Host::VMS | Host::ACORN | Host::ATARI | Host::ATHEOS | Host::BEOS | Host::QDOS | Host::TANDEM => {
			let links = matches!(entry.host, Host::UNIX | Host::ATARI | Host::ATHEOS | Host::BEOS | Host::VMS);
			let field = if high == 0 { fields::permissions(&entry.extra) } else { None };
			let known = match field {
				None => Some(high),
				Some(Permissions::Known(mode)) => Some(mode),
				Some(Permissions::Unreadable) => None,
			};
			if let Some(mode) = known {
				return Attributes { mode, link: links && mode & KIND == LINK };
			}
		},
		// PKZIP for Unix says that it is DOS, and has the permissions there nevertheless.
		Host::FAT => mode = high,
		_ => {},
	}
	let directory = entry.external & DOS_DIRECTORY != 0 || name.ends_with('/');
	let bits = if entry.external & DOS_READ_ONLY != 0 { 0 } else { 2 } | u32::from(directory);
	if mode & 0o700 == 0o400 | bits << 6 {
		return Attributes { mode, link: entry.host == Host::FAT && mode & KIND == LINK };
	}
	Attributes { mode: (0o444 | bits << 6 | bits << 3 | bits) & !mask, link: false }
}

const HOSTS: [(&str, &str); 20] = [
	("fat", "MS-DOS, OS/2 or NT FAT"),
	("ami", "Amiga"),
	("vms", "VMS"),
	("unx", "Unix"),
	("cms", "VM/CMS"),
	("atr", "Atari ST"),
	("hpf", "OS/2 or NT HPFS"),
	("mac", "Macintosh HFS"),
	("zzz", "Z-System"),
	("cpm", "CP/M"),
	("t20", "TOPS-20"),
	("ntf", "NTFS"),
	("qds", "SMS/QDOS"),
	("aco", "Acorn RISC OS"),
	("vft", "Win32 VFAT"),
	("mvs", "MVS"),
	("be ", "BeOS"),
	("nsk", "Tandem NSK"),
	("ths", "Theos"),
	("osx", "Mac OS/X (Darwin)"),
];

fn host_names(host: Host) -> Option<(&'static str, &'static str)> {
	if host == Host::ATHEOS { Some(("ath", "AtheOS")) } else { HOSTS.get(usize::from(host.0)).copied() }
}

pub fn host_in_short(host: Host) -> &'static str {
	host_names(host).map_or("???", |(short, _)| short)
}

pub fn host_in_long(host: Host) -> String {
	host_names(host).map_or_else(|| format!("unknown ({})", host.0), |(_, long)| long.to_owned())
}

/// The permissions as `ls -l` shows them.
pub enum Letters {
	Unix(String),
	Dos(String),
}

/// Whether the system had other attributes than those of Unix.
fn is_like_dos(host: Host) -> bool {
	const VFAT: Host = Host(14);
	matches!(host, Host::FAT | Host::HPFS | Host::NTFS | VFAT | Host::VM_CMS | Host::MVS | Host::ACORN)
}

/// `lonely` is what stands for a group bit that needs the permission to execute.
fn unix_letters(mode: u32, lonely: char) -> String {
	let kind = match mode & KIND {
		0o040_000 => 'd',
		0o100_000 => '-',
		LINK => 'l',
		0o060_000 => 'b',
		0o020_000 => 'c',
		0o010_000 => 'p',
		0o140_000 => 's',
		_ => '?',
	};
	let mut text = String::from(kind);
	for (shift, special, both, alone) in [(6, 0o4000, 's', 'S'), (3, 0o2000, 's', lonely), (0, 0o1000, 't', 'T')] {
		let bits = mode >> shift;
		text.push(if bits & 4 != 0 { 'r' } else { '-' });
		text.push(if bits & 2 != 0 { 'w' } else { '-' });
		text.push(match (bits & 1 != 0, mode & special != 0) {
			(true, true) => both,
			(false, true) => alone,
			(true, false) => 'x',
			(false, false) => '-',
		});
	}
	text
}

fn dos_letters(external: u32, name: &str) -> String {
	let flag = |bit: u32, letter: char| if external & bit != 0 { letter } else { '-' };
	let runs = name.rsplit_once('.').is_some_and(|(_, ending)| {
		let start = ending.get(..3).unwrap_or_default().to_ascii_lowercase();
		["com", "exe", "btm", "cmd", "bat"].contains(&start.as_str())
	});
	let label = external & DOS_LABEL != 0;
	[
		if label { 'V' } else { flag(DOS_DIRECTORY, 'd') },
		'r',
		if external & DOS_READ_ONLY != 0 { '-' } else { 'w' },
		if !label && runs { 'x' } else { flag(DOS_DIRECTORY, 'x') },
		flag(32, 'a'),
		flag(2, 'h'),
		flag(4, 's'),
	]
	.iter()
	.collect()
}

pub fn in_short(entry: &Entry, name: &str) -> Letters {
	let (external, mode) = (entry.external, entry.external >> 16);
	let write = if external & DOS_READ_ONLY != 0 { 0 } else { 0o200 };
	let from_dos = 0o400 | write | (external & DOS_DIRECTORY) << 2;
	if is_like_dos(entry.host) && (entry.host != Host::FAT || mode & 0o700 != from_dos) {
		return Letters::Dos(dos_letters(external, name));
	}
	Letters::Unix(unix_letters(mode, 'S'))
}

/// Lines with a label and a value.
pub fn in_long(entry: &Entry) -> [(String, String); 2] {
	let mode = entry.external >> 16;
	let own = if is_like_dos(entry.host) || matches!(entry.host, Host::VMS | Host::AMIGA | Host::THEOS) {
		("non-MSDOS external file attributes".to_owned(), format!("{:06X} hex", entry.external >> 8))
	} else {
		(format!("Unix file attributes ({mode:06o} octal)"), unix_letters(mode, 'l'))
	};
	let dos = entry.external & 0xff;
	let value = match dos {
		0 => "none".to_owned(),
		DOS_READ_ONLY => "read-only".to_owned(),
		_ => {
			let words = ["rdo ", "hid ", "sys ", "lab ", "dir ", "arc ", "lnk ", "exe"];
			let set = words.iter().enumerate().filter(|(bit, _)| dos >> bit & 1 != 0);
			set.map(|(_, word)| *word).collect()
		},
	};
	[own, (format!("MS-DOS file attributes ({dos:02X} hex)"), value)]
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn letters_are_those_of_ls() {
		for (mode, expected) in [
			(0o100_644, "-rw-r--r--"),
			(0o040_755, "drwxr-xr-x"),
			(0o120_777, "lrwxrwxrwx"),
			(0o104_755, "-rwsr-xr-x"),
			(0o107_644, "-rwSr-Sr-T"),
			(0o041_777, "drwxrwxrwt"),
			(0, "?---------"),
		] {
			assert_eq!(unix_letters(mode, 'S'), expected, "{mode:o}");
		}
		for (external, name, expected) in [
			(0x20, "a.txt", "-rw-a--"),
			(0x10, "d/", "drwx---"),
			(0x27, "A.EXE", "-r-xahs"),
			(8, "label.exe", "Vrw----"),
		] {
			assert_eq!(dos_letters(external, name), expected, "{external:x}");
		}
	}
}
