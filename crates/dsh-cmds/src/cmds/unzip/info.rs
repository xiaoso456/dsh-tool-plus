//! The listings of zipinfo.

use super::{
	archive::{Archive, ENCRYPTED, End, Host, STREAMED},
	attributes,
	console::{Code, Console, plural, shown},
	directory::{Directory, Listed},
	info_fields,
	list::{saved, show_comment},
	method,
	names::Naming,
	options::{Format, Report},
};
use crate::moment::calendar;

/// What is known about the archive as a whole.
pub fn show_end(report: &Report, archive: &Archive, end: &End, console: &mut Console) {
	if report.format != Format::Verbose {
		if report.header {
			console.say(format!("Zip file size: {} bytes, number of entries: {}\n", archive.length, end.entries));
		}
		return;
	}
	let entries = |count: u64| if count == 1 { "entry" } else { "entries" };
	let both = |number: u64| format!("{number:>11} ({number:016X}h)");
	let bytes = |number: u64| format!("{number} ({number:016X}h)");
	let (length, real, expected) = (both(archive.length), both(end.at), both(end.expected()));
	console.say(format!(
		"\nEnd-of-central-directory record:\n-------------------------------\n\n\
		\x20 Zip archive file size:               {length}\n\
		\x20 Actual end-cent-dir record offset:   {real}\n\
		\x20 Expected end-cent-dir record offset: {expected}\n\
		\x20 (based on the length of the central directory and its expected offset)\n\n"
	));
	let (offset, size) = (bytes(end.offset), bytes(end.size));
	let total = format!("{} {}", end.entries, entries(end.entries));
	console.say(if end.disk == 0 {
		format!(
			"  This zipfile constitutes the sole disk of a single-part archive; its\n\
			\x20 central directory contains {total}.\n\
			\x20 The central directory is {size} bytes long,\n\
			\x20 and its (expected) offset in bytes from the beginning of the zipfile\n\
			\x20 is {offset}.\n\n"
		)
	} else {
		format!(
			"  This zipfile constitutes disk {} of a multi-part archive.  The central\n\
			\x20 directory starts on disk {} at an offset within that archive part\n\
			\x20 of {offset} bytes.  The entire\n\
			\x20 central directory is {size} bytes long.\n\
			\x20 {} of the archive entries {} contained within this zipfile volume,\n\
			\x20 out of a total of {total}.\n\n",
			u64::from(end.disk) + 1,
			u64::from(end.first_disk) + 1,
			end.entries_here,
			if end.entries_here == 1 { "is" } else { "are" },
		)
	});
}

pub fn show(report: &Report, naming: &Naming, directory: &mut Directory, console: &mut Console) -> Code {
	let (mut count, mut size, mut packed) = (0, 0u64, 0u64);
	let mut previous = Some(0);
	loop {
		let listed = match directory.next(console) {
			Ok(Some(listed)) => listed,
			Ok(None) => break,
			Err(code) => return code,
		};
		if !listed.wanted {
			previous = None;
			continue;
		}
		match report.format {
			Format::Nothing => {},
			Format::Names | Format::NamesAndTotals => console.say(shown(&listed.name) + "\n"),
			Format::Short | Format::Medium | Format::Long => show_line(report, &listed, console),
			Format::Verbose => previous = show_all(naming, &listed, previous, console),
		}
		count += 1;
		size = size.wrapping_add(listed.entry.size);
		packed = packed.wrapping_add(listed.entry.packed_data());
	}
	if report.totals {
		let saved = saved(size, packed);
		let (sign, part) = (if saved < 0 { "-" } else { "" }, saved.abs());
		let files = format!("{count} file{}", plural(count));
		let ratio = format!("{sign}{}.{}%", part / 10, part % 10);
		console.say(format!("{files}, {size} bytes uncompressed, {packed} bytes compressed:  {ratio}\n"));
	}
	directory.selection().complain(console);
	let code = directory.conclude(console);
	if report.format == Format::Verbose {
		console.say("\n");
	}
	if count == 0 { Code::Nothing } else { code }
}

const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

fn month_name(month: u32) -> String {
	let name = month.checked_sub(1).and_then(|at| MONTHS.get(at as usize));
	name.map_or_else(|| format!("{month:03}"), |name| (*name).to_owned())
}

fn show_line(report: &Report, listed: &Listed, console: &mut Console) {
	let entry = &listed.entry;
	let version = format!("{}.{}", entry.version / 10, entry.version % 10);
	let attributes = match attributes::in_short(entry, &listed.name) {
		attributes::Letters::Unix(letters) => format!("{letters} {version:>4}"),
		attributes::Letters::Dos(letters) => format!("{letters}     {version}"),
	};
	let kind = match (entry.internal & 1 != 0, entry.flags & ENCRYPTED != 0) {
		(true, true) => 'T',
		(true, false) => 't',
		(false, true) => 'B',
		(false, false) => 'b',
	};
	// Only the header in front of the data may have a field, which this bit tells.
	let hidden = entry.external & 0x8000 != 0 && matches!(entry.host, Host::UNIX | Host::HPFS | Host::NTFS);
	let extra = match (!entry.extra.is_empty() || hidden, entry.flags & STREAMED != 0) {
		(true, true) => 'X',
		(true, false) => 'x',
		(false, true) => 'l',
		(false, false) => '-',
	};
	let packed = match report.format {
		Format::Medium => format!("{:>3}%", (saved(entry.size, entry.packed_data()) + 5) / 10),
		Format::Long => format!(" {:>8}", entry.packed),
		_ => String::new(),
	};
	let local = entry.modified().and_then(|seconds| calendar(seconds, false));
	let [year, month, day, hour, minute, second] = local.unwrap_or_else(|| entry.time.parts());
	let time = if report.decimal_time {
		format!("{year:04}{month:02}{day:02}.{hour:02}{minute:02}{second:02}")
	} else {
		format!("{:02}-{}-{day:02} {hour:02}:{minute:02}", year % 100, month_name(month))
	};
	let (host, size, method) = (attributes::host_in_short(entry.host), entry.size, method::in_short(entry));
	console.say(format!("{attributes} {host} {size:>8} {kind}{extra}{packed} {method} {time} {}\n", shown(&listed.name)));
}

fn date_and_time([year, month, day, hour, minute, second]: [u32; 6]) -> String {
	format!("{year} {} {day} {hour:02}:{minute:02}:{second:02}", month_name(month))
}

/// Shows all there is to know. `previous` is where the entry before this one should
/// end, unless nobody knows; this one's end is what comes back.
fn show_all(naming: &Naming, listed: &Listed, previous: Option<u64>, console: &mut Console) -> Option<u64> {
	let entry = &listed.entry;
	console.say(format!("\nCentral directory entry #{}:\n---------------------------\n\n", listed.number));
	if let Some(extra) = previous.filter(|end| *end > 0).and_then(|end| entry.offset.checked_sub(end)).filter(|extra| *extra > 0) {
		console.say(format!("  There are an extra {extra} bytes preceding this file.\n\n"));
	}
	let offset = entry.offset;
	console.say(format!(
		"  {}\n\n  offset of local header from start of archive:   {offset}\n{:50}({offset:016X}h) bytes\n",
		shown(&listed.name),
		"",
	));
	let mut line = |label: &str, value: String| console.say(format!("  {:<48}{value}\n", format!("{label}:")));
	let version = |version: u8| format!("{}.{}", version / 10, version % 10);
	let yes = |yes: bool| if yes { "yes" } else { "no" }.to_owned();
	line("file system or operating system of origin", attributes::host_in_long(entry.host));
	line("version of encoding software", version(entry.version));
	line("minimum file system compatibility required", attributes::host_in_long(entry.needed_host));
	line("minimum software version required to extract", version(entry.needed_version));
	line("compression method", method::in_long(entry));
	if entry.method == super::unpack::IMPLODED {
		line("size of sliding dictionary (implosion)", format!("{}K", method::dictionary(entry)));
		line("number of Shannon-Fano trees (implosion)", method::trees(entry).to_string());
	} else if let Some(effort) = method::effort_word(entry) {
		line("compression sub-type (deflation)", effort.to_owned());
	}
	line("file security status", if entry.is_encrypted() { "encrypted" } else { "not encrypted" }.to_owned());
	line("extended local header", yes(entry.flags & STREAMED != 0));
	line("file last modified on (DOS date/time)", date_and_time(entry.time.parts()));
	if let Some(seconds) = entry.modified() {
		for (utc, zone) in [(false, "local"), (true, "UTC")] {
			let time = calendar(seconds, utc).map_or_else(|| "???? ??? ?? ??:??:??".to_owned(), date_and_time);
			line("file last modified on (UT extra field modtime)", format!("{time} {zone}"));
		}
	}
	line("32-bit CRC value (hex)", format!("{:08x}", entry.crc));
	line("compressed size", format!("{} bytes", entry.packed));
	line("uncompressed size", format!("{} bytes", entry.size));
	line("length of filename", format!("{} characters", entry.raw_name.len()));
	line("length of extra field", format!("{} bytes", entry.extra.len()));
	line("length of file comment", format!("{} characters", entry.comment.len()));
	line("disk number on which file begins", format!("disk {}", u64::from(entry.disk) + 1));
	let kind = match entry.internal & 3 {
		0 => "binary",
		2 => "ebcdic",
		_ => "text",
	};
	line("apparent file type", kind.to_owned());
	for (label, value) in attributes::in_long(entry) {
		line(&label, value);
	}

	let head = 30 + entry.raw_name.len() as u64 + entry.extra.len() as u64;
	let end = info_fields::show(entry, offset.saturating_add(head).saturating_add(entry.packed), console);
	if entry.comment.is_empty() {
		console.say("\n  There is no file comment.\n");
	} else {
		console.say("\n------------------------- file comment begins ----------------------------\n");
		show_comment(&naming.decode_comment(&entry.comment, listed.traits), console);
		console.say("-------------------------- file comment ends -----------------------------\n");
	}
	end
}
