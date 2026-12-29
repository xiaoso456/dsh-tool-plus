//! What the verbose listing of zipinfo says about the extra fields of an entry.

use super::{
	archive::{Entry, Host},
	bytes::{u16_at, u32_at},
	console::Console,
	fields::{self, TIMES, UNICODE_NAME, ZIP64},
};

const UNICODE_COMMENT: u16 = 0x6375;
const OS2: u16 = 0x0009;
const OS2_ACL: u16 = 0x4c41;
const SECURITY: u16 = 0x4453;
const MD5: u16 = 0x4b46;

const NAMES: [(u16, &str); 31] = [
	(ZIP64, "PKWARE 64-bit sizes"),
	(0x0007, "PKWARE AV"),
	(OS2, "OS/2"),
	(0x000a, "PKWARE Win32"),
	(fields::PKWARE_VMS, "PKWARE VMS"),
	(fields::PKWARE_UNIX, "PKWARE Unix"),
	(0x4d49, "Info-ZIP VMS"),
	(fields::UNIX, "old Info-ZIP Unix/OS2/NT"),
	(fields::UNIX_2, "Unix UID/GID (16-bit)"),
	(fields::UNIX_3, "Unix UID/GID (any size)"),
	(TIMES, "universal time"),
	(UNICODE_NAME, "UTF8 path name"),
	(UNICODE_COMMENT, "UTF8 entry comment"),
	(0x334d, "new Info-ZIP Macintosh"),
	(0x07c8, "old Info-ZIP Macintosh"),
	(0x2605, "ZipIt Macintosh"),
	(0x2705, "ZipIt Macintosh (short)"),
	(0x4d63, "SmartZip Macintosh"),
	(0x4704, "VM/CMS"),
	(0x470f, "MVS"),
	(OS2_ACL, "OS/2 ACL"),
	(SECURITY, "Security Descriptor"),
	(0x7441, "AtheOS"),
	(0x6542, "BeOS"),
	(0xfb4a, "SMS/QDOS"),
	(0x5356, "AOS/VS"),
	(0x4341, "Acorn SparkFS"),
	(0x4154, "Tandem NSK"),
	(0x6854, "Theos"),
	(MD5, "Fred Kantor MD5"),
	(fields::ASI_UNIX, "ASi Unix"),
];

fn hex(bytes: &[u8]) -> String {
	bytes.iter().map(|byte| format!(" {byte:02x}")).collect()
}

/// Where the data of the entry ends as far as the directory tells, which `end` is the
/// first guess for. The fields in front of the data may be longer than those here.
pub fn show(entry: &Entry, end: u64, console: &mut Console) -> Option<u64> {
	let mut end = Some(end);
	let grow = |end: &mut Option<u64>, by: i64| *end = end.and_then(|end| end.checked_add_signed(by));
	if !entry.extra.is_empty() {
		console.say("\n  The central-directory extra field contains:");
		let mut rest = entry.extra.as_slice();
		while let Some((head, after)) = rest.split_at_checked(4) {
			let (id, mut length) = (u16_at(head, 0), usize::from(u16_at(head, 2)));
			if length > after.len() {
				console.tell_apart(format!(
					"\n  error: EF data block (type 0x{id:04x}) size {length} exceeds remaining extra field\n\
					\x20        space {}; block length has been truncated.\n",
					after.len()
				));
				length = after.len();
			}
			let (data, after) = after.split_at(length);
			rest = after;
			let name = NAMES.iter().find(|(known, _)| *known == id).map_or("unknown", |(_, name)| name);
			console.say(format!("\n  - A subfield with ID 0x{id:04x} ({name}) and {length} data bytes{}.", describe(id, data)));
			match id {
				// The one in front of the data has no place for the offset.
				ZIP64 if entry.offset > u32::MAX.into() => grow(&mut end, if length == 8 { -12 } else { -8 }),
				fields::UNIX if entry.host == Host::UNIX => grow(&mut end, 4),
				fields::UNIX_2 => grow(&mut end, 4),
				TIMES => {
					let more = data.first().map_or(0, |flags| (flags & 6).count_ones());
					grow(&mut end, i64::from(more) * 4);
				},
				OS2 | OS2_ACL | SECURITY if length >= 4 => end = None,
				_ => {},
			}
		}
		console.say("\n");
	}
	// Two bits that tell of a field that is only in front of the data.
	let (times, owner) = (entry.external & 0x8000 != 0, entry.external & 0x4000 != 0);
	let sure = matches!(entry.host, Host::UNIX | Host::HPFS | Host::NTFS);
	if times && (sure || (entry.host == Host::FAT && !owner)) {
		let (verb, length) = (if sure { "is" } else { "may be" }, if sure && owner { 12 } else { 8 });
		let what = if sure && owner { "times and Unix UID/GID" } else { "times only" };
		console.say(format!(
			"\n  There {verb} a local extra field with ID 0x5855 (old Info-ZIP Unix/OS2/NT) and\n\
			\x20 {length} data bytes (GMT modification/access {what}).\n"
		));
		if sure {
			grow(&mut end, length);
		}
	}
	end
}

/// What is in a field, after its length was told.
fn describe(id: u16, data: &[u8]) -> String {
	let bytes_of = |what: &str| format!(".\n    The local extra field has {} bytes of {what}", u32_at(data, 0));
	match id {
		OS2 if data.len() >= 4 => {
			bytes_of("OS/2 extended attributes.\n    (May not match OS/2 \"dir\" amount due to storage method)")
		},
		OS2_ACL if data.len() >= 4 => bytes_of("access control list information"),
		SECURITY if data.len() >= 4 => bytes_of("NT security descriptor data"),
		TIMES if !data.is_empty() => {
			let all = [(1, "modification"), (2, "access"), (4, "creation")];
			let kinds: Vec<_> = all.iter().filter(|(bit, _)| data[0] & bit != 0).map(|(_, kind)| *kind).collect();
			let ending = if kinds.len() == 1 { "" } else { "s" };
			if kinds.is_empty() {
				String::new()
			} else {
				format!(".\n    The local extra field has UTC/GMT {} time{ending}", kinds.join("/"))
			}
		},
		UNICODE_NAME | UNICODE_COMMENT if data.len() >= 5 => {
			let about = format!("in the extra field (V{}, ASCII name CRC `{:08x}') are:\n   ", data[0], u32_at(data, 1));
			if data.len() <= 29 {
				let about = about.replacen("in the", "of the", 1);
				format!(".\n    The UTF8 data {about}{}", hex(&data[5..]))
			} else {
				format!(". The first\n    24 UTF8 bytes {about}{}", hex(&data[5..29]))
			}
		},
		MD5 if data.len() >= 19 => {
			let sum: String = data[..16].iter().rev().map(|byte| format!("{byte:02x}")).collect();
			format!(".\n    The 128-bit MD5 signature is {sum}")
		},
		_ if data.is_empty() => String::new(),
		_ if data.len() <= 24 => format!(":\n   {}", hex(data)),
		_ => format!(".  The first\n    20 are:  {}", hex(&data[..20])),
	}
}
