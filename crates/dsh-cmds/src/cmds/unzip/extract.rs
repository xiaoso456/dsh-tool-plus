//! Unpacks or tests the members of an archive.

use std::fs;

use super::{
	archive::{Archive, Cursor, ENCRYPTED, ENCRYPTION_HEAD, End, Header, Host, STREAMED, UTF8, skip_descriptor},
	attributes::{self, Attributes},
	bytes::u16_at,
	console::{Code, Console, column, plural, shown},
	cover::Cover,
	directory::{Directory, Listed, hint_at_damage},
	disk::{self, Link, Traits},
	fields::{Fields, Stamps},
	method,
	names::Naming,
	options::{Conversion, Existing, Extraction, Target},
	output::{Copied, Sink, copy},
	password::{Key, Passwords},
	place::{Place, Spot},
	unpack::{self, BZIPPED, DEFLATED, DEFLATED_64, ENCRYPTED_AES, IMPLODED, Packed, Refusal, SHRUNK, STORED},
};
use crate::moment::round_up;

const OVERLAP: &str = "error: invalid zip file with overlapped components (possible zip bomb)\n";
/// What of the directory is read before the first of its members is unpacked. Members
/// that cannot be unpacked are named first.
const BLOCK: usize = 16_384;

/// What stays the same from one archive to the next.
pub struct Work<'a> {
	pub how: &'a Extraction,
	pub quiet: bool,
	/// Not even the result of a test is shown.
	pub silent: bool,
	/// No names were given.
	pub everything: bool,
	/// The answers of the user change it.
	pub existing: Existing,
	pub passwords: Passwords,
	pub place: Place,
	/// The permissions that nobody gets by default.
	pub mask: u32,
}

/// There is no point in going on.
struct Stop;

/// An entry that shall be unpacked.
struct Member {
	listed: Listed,
	attributes: Attributes,
}

pub struct Extractor<'a, 'b> {
	work: &'a mut Work<'b>,
	archive: &'a Archive,
	cursor: Cursor,
	naming: &'a Naming,
	console: &'a mut Console,
	/// How far everything is from where the archive says.
	shift: i64,
	/// The same before it turned out to be wrong.
	old_shift: i64,
	cover: Cover,
	worst: Code,
	count: u64,
	skipped: u64,
	locked: u64,
	links: Vec<Link>,
	directories: Vec<disk::Directory>,
	told_backslash: bool,
}

/// How a name fares on the disk.
enum Way {
	Go(String),
	Skip,
}

impl<'a, 'b> Extractor<'a, 'b> {
	pub fn new(
		work: &'a mut Work<'b>,
		archive: &'a Archive,
		naming: &'a Naming,
		shift: i64,
		console: &'a mut Console,
	) -> Self {
		work.passwords.next_archive();
		Self {
			work,
			archive,
			cursor: archive.cursor(),
			naming,
			console,
			shift,
			old_shift: 0,
			cover: Cover::default(),
			worst: Code::Fine,
			count: 0,
			skipped: 0,
			locked: 0,
			links: Vec::new(),
			directories: Vec::new(),
			told_backslash: false,
		}
	}

	fn note(&mut self, code: Code) {
		self.worst = self.worst.max(code);
	}

	fn tell(&mut self, code: Code, message: impl AsRef<str>) {
		self.console.tell(message);
		self.note(code);
	}

	pub fn run(mut self, directory: &mut Directory, end: &End) -> Code {
		if !self.cover_structure(end) {
			self.tell(Code::Bomb, OVERLAP);
			return self.worst;
		}
		let mut complete = false;
		let mut stopped = false;
		while !complete && !stopped {
			let mut members = Vec::new();
			while members.len() < BLOCK && !complete {
				match directory.next(self.console) {
					Ok(Some(listed)) if listed.wanted => members.extend(self.accept(listed)),
					Ok(Some(_)) => {},
					Ok(None) => complete = true,
					Err(code) => {
						self.note(code);
						complete = true;
					},
				}
			}
			for member in members {
				self.count += 1;
				if self.process(&member).is_err() {
					stopped = true;
					break;
				}
			}
		}
		self.finish_disk();
		if stopped {
			return self.worst;
		}
		if directory.selection().complain(self.console) && self.worst <= Code::Warning {
			self.worst = Code::Nothing;
		}
		let code = directory.conclude(self.console);
		self.note(code);
		if directory.stray() {
			hint_at_damage(self.console);
		}
		if self.work.how.target == Target::Test && !self.work.silent {
			self.sum_up();
		}
		self.result()
	}

	/// Marks everything that is not a member.
	fn cover_structure(&mut self, end: &End) -> bool {
		let extra = u64::try_from(self.shift).unwrap_or(0);
		let start = end.offset.saturating_add_signed(self.shift);
		let own = [(start, start.saturating_add(end.size)), (0, extra), end.span_64.unwrap_or_default(), end.span];
		own.into_iter().all(|(start, end)| self.cover.add(start, end))
	}

	/// Tells why a member cannot be unpacked, if so.
	fn accept(&mut self, listed: Listed) -> Option<Member> {
		const OWN_VERSION: u8 = 46;
		const VMS_VERSION: u8 = 42;
		let entry = &listed.entry;
		let method = unpack::method_of(entry.method, &entry.extra);
		// What AES needs is newer than all else that is known here.
		let aes = entry.method == ENCRYPTED_AES && method != ENCRYPTED_AES;
		let from_vms = entry.needed_host == Host::VMS;
		let (known, system) = if from_vms { (VMS_VERSION, "VMS") } else { (OWN_VERSION, "PK") };
		let name = column(&listed.name);
		let obstacle = if entry.needed_version > known && !aes {
			let version = |version: u8| format!("v{}.{}", version / 10, version % 10);
			Some(format!("need {system} compat. {} (can do {})", version(entry.needed_version), version(known)))
		} else if !matches!(method, STORED | SHRUNK | IMPLODED | DEFLATED | DEFLATED_64 | BZIPPED) {
			Some(match method::plain(method) {
				Some(method) => format!("`{method}' method not supported"),
				None => format!("unsupported compression method {method}"),
			})
		} else {
			None
		};
		if let Some(obstacle) = obstacle {
			if !self.work.quiet {
				self.console.tell(format!("   skipping: {name}  {obstacle}\n"));
			}
			self.skipped += 1;
			return None;
		}
		if from_vms && self.work.how.target != Target::Test && self.work.existing != Existing::Replace {
			let question = format!("\n{}:  stored in VMS format.  Extract anyway? (y/n) ", shown(&listed.name));
			if !self.console.ask(&question).is_some_and(|answer| answer.starts_with(['y', 'Y'])) {
				self.skipped += 1;
				return None;
			}
		}
		let attributes = attributes::read(entry, &listed.name, self.work.mask);
		Some(Member { listed, attributes })
	}

	fn process(&mut self, member: &Member) -> Result<(), Stop> {
		let Some((start, mut header)) = self.find_header(member)? else { return Ok(()) };
		self.compare(member, &mut header);
		let packed = Packed::new(&header);
		let encrypted = member.listed.entry.is_encrypted();
		let mut key = None;
		if encrypted {
			let name = &member.listed.name;
			match self.work.passwords.find(&packed, &mut self.cursor, &self.archive.name, name) {
				Key::Right(right) => key = Some(right),
				Key::Wrong => {
					if !self.work.quiet {
						self.console.tell(format!("   skipping: {}  incorrect password\n", column(name)));
					}
					self.locked += 1;
					return Ok(());
				},
				problem => {
					let code = if matches!(problem, Key::Unknown) { Code::NoPassword } else { Code::Error };
					self.tell(code, format!("   skipping: {}  unable to get password\n", column(name)));
					return Ok(());
				},
			}
		}
		let path = match self.work.how.target {
			Target::Disk => match self.find_way(member, &header) {
				Way::Go(path) => Some(path),
				Way::Skip => return Ok(()),
			},
			_ => None,
		};
		self.unpack(member, &header, &packed, key.as_deref(), path)?;
		if !self.cover.add(start, self.cursor.at()) {
			self.tell(Code::Bomb, OVERLAP);
			return Err(Stop);
		}
		Ok(())
	}

	/// Goes to the data of a member. Tells where its header is and what is in there.
	fn find_header(&mut self, member: &Member) -> Result<Option<(u64, Header)>, Stop> {
		let (number, offset) = (self.count, member.listed.entry.offset);
		let start = offset.checked_add_signed(self.shift);
		if start.is_some_and(|start| self.cover.has(start)) {
			self.tell(Code::Bomb, OVERLAP);
			return Err(Stop);
		}
		let mut found = self.header_at(start, number);
		let first = number == 1 && self.shift != 0;
		if matches!(found, Found::Nothing) && (first || (self.shift == 0 && self.old_shift != 0)) {
			self.console.tell("  (attempting to re-compensate)\n");
			if self.shift != 0 {
				self.old_shift = std::mem::take(&mut self.shift);
			} else {
				self.shift = self.old_shift;
			}
			let start = offset.checked_add_signed(self.shift);
			found = self.header_at(start, number);
			if matches!(found, Found::Nothing) {
				self.note(Code::Damaged);
			}
		}
		Ok(match found {
			Found::Header(start, header) => Some((start, *header)),
			_ => None,
		})
	}

	/// Tells the user if there is no header.
	fn header_at(&mut self, start: Option<u64>, number: u64) -> Found {
		let Some(start) = start else {
			let name = &self.archive.name;
			self.console.tell(format!("error [{name}]:  attempt to seek before beginning of zipfile\n"));
			hint_at_damage(self.console);
			self.note(Code::Damaged);
			return Found::Nothing;
		};
		let header = self.cursor.go_to(start).and_then(|()| Header::read(&mut self.cursor));
		let problem = match header {
			Ok(Some(header)) => return Found::Header(start, Box::new(header)),
			Ok(None) => "local header sig",
			Err(_) if self.archive.length > start + 4 => {
				self.console.tell_apart(format!("file #{number}:  bad local header\n"));
				self.note(Code::EndOfFile);
				return Found::Cut;
			},
			Err(_) => "EOF",
		};
		let code = if problem == "EOF" { Code::Damaged } else { Code::Error };
		self.tell(code, format!("file #{number}:  bad zipfile offset ({problem}):  {start}\n"));
		if problem == "EOF" { Found::Cut } else { Found::Nothing }
	}

	/// Settles where the header and the directory do not agree.
	fn compare(&mut self, member: &Member, header: &mut Header) {
		let Listed { entry, name, traits, .. } = &member.listed;
		if header.flags & STREAMED != 0 {
			(header.crc, header.packed, header.size) = (entry.crc, entry.packed, entry.size);
		}
		if (header.flags & UTF8 != 0) != traits.utf8 {
			if !self.work.quiet {
				self.console.tell_apart(format!(
					"file #{} ({}):\n         mismatch between local and central GPF bit 11 (\"UTF-8\"),\n\
					\x20        continuing with central flag (IsUTF8 = {})\n",
					self.count,
					shown(name),
					u8::from(traits.utf8)
				));
			}
			self.note(Code::Warning);
		}
		if header.incomplete {
			self.tell(Code::Warning, "warning:  extra field (type: 0x0001) corrupt.  Continuing...\n");
		}
		let local = self.naming.of_header(header, *traits, self.console);
		if local != *name {
			let (name, local) = (shown(name), shown(&local));
			self.tell(
				Code::Warning,
				format!(
					"{name}:  mismatching \"local\" filename ({local}),\n\
					\x20        continuing with \"central\" filename version\n"
				),
			);
		}
		// The directory decides whether there is a password.
		header.flags = header.flags & !ENCRYPTED | entry.flags & ENCRYPTED;
		if header.method == STORED {
			let head = if entry.is_encrypted() { ENCRYPTION_HEAD } else { 0 };
			if let Some(real) = header.packed.checked_sub(head).filter(|real| *real != header.size) {
				let (name, size) = (shown(name), header.size);
				self.tell(
					Code::Warning,
					format!(
						"{name}:  ucsize {size} <> csize {real} for STORED entry\n\
						\x20        continuing with \"compressed\" size value\n"
					),
				);
				header.size = real;
			}
		}
	}

	/// Finds the path for a member, and asks what to do if there is something.
	fn find_way(&mut self, member: &Member, header: &Header) -> Way {
		let mut name = member.listed.name.clone();
		let host = member.listed.entry.host;
		if host == Host::FAT && !name.contains('/') && name.contains('\\') {
			if !self.told_backslash {
				self.told_backslash = true;
				let archive = &self.archive.name;
				self.console.tell_apart(format!("warning:  {archive} appears to use backslashes as path separators\n"));
				self.note(Code::Warning);
			}
			name = name.replace('\\', "/");
		}
		if name.starts_with('/') {
			let message = format!("warning:  stripped absolute path spec from {}\n", shown(&name));
			self.tell(Code::Warning, message);
			name = name.trim_start_matches('/').to_owned();
		}
		if member.listed.traits.label {
			self.console.tell(format!("   skipping: {}  volume label\n", column(&name)));
			return Way::Skip;
		}
		let mut renamed = false;
		loop {
			let (spot, code) = self.work.place.find(&name, renamed, self.work.quiet, self.console);
			self.note(code);
			let path = match spot {
				Spot::File(path) => path,
				Spot::NewDirectory(path) => {
					if !self.work.quiet {
						self.console.say(format!("   creating: {}\n", shown(&path)));
					}
					let traits = Traits::new(member.attributes, host, header);
					self.directories.push(disk::Directory::new(path, traits, self.work.how));
					return Way::Skip;
				},
				Spot::Nothing => return Way::Skip,
				Spot::Failed => {
					self.note(Code::Error);
					return Way::Skip;
				},
			};
			match self.check_existing(&path, header, renamed) {
				Some(true) => return Way::Go(path),
				Some(false) => return Way::Skip,
				None => {},
			}
			match self.ask_about(&path) {
				Answer::Replace => return Way::Go(path),
				Answer::Keep => return Way::Skip,
				Answer::Rename(new) => (name, renamed) = (new, true),
			}
		}
	}

	/// Whether to write the file, if there is no need to ask.
	fn check_existing(&mut self, path: &str, header: &Header, renamed: bool) -> Option<bool> {
		let how = self.work.how;
		let existing = self.work.existing;
		let Ok(link) = fs::symlink_metadata(path) else { return Some(!how.freshen || renamed) };
		let newer = if link.is_symlink() {
			if !self.work.quiet && existing != Existing::Replace {
				let real = if fs::metadata(path).is_ok() { "" } else { " with no real file" };
				self.console.say(format!("{} exists and is a symbolic link{real}.\n", shown(path)));
			}
			false
		} else {
			let there = link.modified().map_or(0, |time| filetime::FileTime::from(time).unix_seconds());
			match Stamps::read(&header.extra, false, header.time).modified {
				Some(time) => there >= time,
				None => header.time.seconds().is_none_or(|time| round_up(there) >= time),
			}
		};
		if how.update && newer && !renamed {
			return Some(false);
		}
		match existing {
			_ if how.backup => Some(true),
			Existing::Keep => Some(false),
			Existing::Replace => Some(true),
			Existing::Ask => None,
		}
	}

	fn ask_about(&mut self, path: &str) -> Answer {
		loop {
			let question = format!("replace {}? [y]es, [n]o, [A]ll, [N]one, [r]ename: ", shown(path));
			let Some(answer) = self.console.ask(&question) else { return self.no_answer() };
			match answer.chars().next() {
				Some('y' | 'Y') => return Answer::Replace,
				Some('n') => return Answer::Keep,
				Some('A') => {
					self.work.existing = Existing::Replace;
					return Answer::Replace;
				},
				Some('N') => {
					self.work.existing = Existing::Keep;
					return Answer::Keep;
				},
				Some('r' | 'R') => loop {
					let Some(name) = self.console.ask("new name: ") else { return self.no_answer() };
					let name = name.trim_end_matches(['\r', '\n']);
					if !name.is_empty() {
						return Answer::Rename(if cfg!(windows) { name.replace('\\', "/") } else { name.to_owned() });
					}
				},
				_ => {
					let answer = answer.trim_end_matches(['\r', '\n']);
					let answer = if answer.is_empty() { "{ENTER}" } else { answer };
					self.console.tell(format!("error:  invalid response [{}]\n", shown(answer)));
				},
			}
		}
	}

	fn no_answer(&mut self) -> Answer {
		self.console.tell(" NULL\n(EOF or read error, treating as \"[N]one\" ...)\n");
		self.note(Code::Warning);
		self.work.existing = Existing::Keep;
		Answer::Keep
	}

	/// Unpacks what is at the cursor. `path` is where it goes, unless it stays off the disk.
	fn unpack(
		&mut self,
		member: &Member,
		header: &Header,
		packed: &Packed,
		key: Option<&[u8]>,
		path: Option<String>,
	) -> Result<(), Stop> {
		let how = self.work.how;
		let data = self.cursor.at();
		let is_link = member.attributes.link && header.size > 0;
		let mut file = match &path {
			Some(path) => match disk::create(path, how, self.work.existing, self.console) {
				Ok(file) => Some(file),
				Err(code) => {
					self.note(code);
					return Ok(());
				},
			},
			None => None,
		};
		let text = member.listed.entry.internal & 1 != 0;
		let shown_name = path.as_deref().unwrap_or(&member.listed.name);
		if !self.work.quiet {
			self.announce(packed.method, header, shown_name, is_link && path.is_some(), text);
		}

		let mut target = Vec::new();
		let mut sink = match (&mut file, how.target) {
			(Some(file), _) if is_link => Sink::Kept(file, &mut target),
			(Some(file), _) => Sink::File(file),
			(None, Target::Output) => Sink::Console(self.console),
			(None, _) => Sink::Nowhere,
		};
		let convert = match how.conversion {
			Conversion::None => false,
			Conversion::Marked => text,
			Conversion::All => true,
		};
		let result = packed.read(&mut self.cursor, key, |source| copy(source, &mut sink, convert));
		let Copied { checksum, broken, full } = result.unwrap_or_else(|refusal| {
			debug_assert!(!matches!(refusal, Refusal::WrongPassword), "the password was checked before");
			Copied { checksum: 0, broken: true, full: false }
		});
		if full {
			return self.give_up(shown_name);
		}
		if broken {
			self.report_damage(packed.method, shown_name);
		}
		if let (Some(file), Some(path)) = (file, &path) {
			let traits = Traits::new(member.attributes, member.listed.entry.host, header);
			if is_link {
				drop(file);
				if !self.work.quiet {
					self.console.say(format!("-> {} ", shown(&String::from_utf8_lossy(&target))));
				}
				self.links.push(Link { path: path.clone(), target, traits });
			} else {
				disk::finish(file, path, &traits, how, self.work.quiet, self.console);
			}
		}
		if !broken {
			self.check(header, packed, checksum, shown_name);
		}

		let end = self.cursor.go_to(data.saturating_add(header.packed));
		let behind = |cursor: &mut Cursor| if header.flags & STREAMED != 0 { skip_descriptor(cursor, header) } else { Ok(()) };
		if end.and_then(|()| behind(&mut self.cursor)).is_err() {
			self.note(Code::Error);
		}
		Ok(())
	}

	/// The line about a member, which its result will end.
	fn announce(&mut self, method: u16, header: &Header, name: &str, link: bool, text: bool) {
		let how = self.work.how;
		let verb = match method {
			_ if how.target == Target::Test => "test",
			STORED if link => "link",
			STORED => "extract",
			SHRUNK => "unshrink",
			IMPLODED => "explod",
			BZIPPED => "bunzipp",
			_ => "inflat",
		};
		let kind = match how.conversion {
			Conversion::Marked if how.target != Target::Test => match (method, header.size, text) {
				(STORED, 0, _) => "[empty] ",
				(_, _, true) => "[text]  ",
				_ => "[binary]",
			},
			_ => "",
		};
		let end = if how.target == Target::Output { "\n" } else { "" };
		self.console.say(format!("{verb:>8}ing: {}  {kind}{end}", column(name)));
	}

	/// Compares the checksum and ends the line about the member.
	fn check(&mut self, header: &Header, packed: &Packed, checksum: u32, name: &str) {
		let quiet = self.work.quiet;
		if packed.has_checksum() && checksum != header.crc {
			let start = if quiet { column(name) + " " } else { String::new() };
			self.console.tell(format!("{start} bad CRC {checksum:08x}  (should be {:08x})\n", header.crc));
			if packed.is_encrypted() {
				self.console.tell("    (may instead be incorrect password)\n");
			}
			self.note(Code::Error);
			return;
		}
		if self.work.how.target != Target::Test {
			if !quiet {
				self.console.say("\n");
			}
			return;
		}
		let mut fields = Fields(&header.extra);
		fields.by_ref().for_each(drop);
		if fields.0.len() >= 4 {
			let start = if quiet { column(name) + " " } else { String::new() };
			let (length, left) = (u16_at(fields.0, 2), fields.0.len() - 4);
			self.tell(
				Code::Error,
				format!(
					"{start}bad extra-field entry:\n      EF block length ({length} bytes) exceeds remaining EF data ({left} bytes)\n"
				),
			);
		} else if !quiet {
			self.console.say(" OK\n");
		}
	}

	fn report_damage(&mut self, method: u16, name: &str) {
		let verb = match method {
			SHRUNK => "unshrink",
			IMPLODED => "explode",
			BZIPPED => "bunzip",
			_ => "inflate",
		};
		let message = if self.work.quiet {
			format!("  error:  invalid compressed data to {verb} {}\n", shown(name))
		} else {
			format!("\n  error:  invalid compressed data to {verb}\n")
		};
		self.tell(Code::Error, message);
	}

	/// The data could not be written. It may be only this file.
	fn give_up(&mut self, name: &str) -> Result<(), Stop> {
		if self.console.failed() {
			// Nobody is there to read an answer.
			self.note(Code::DiskFull);
			return Err(Stop);
		}
		let name = shown(name);
		let question = format!("\n{name}:  write error (disk full?).  Continue? (y/n/^C) ");
		if self.console.ask(&question).is_some_and(|answer| answer.starts_with('y')) {
			self.note(Code::Warning);
			return Ok(());
		}
		self.console.tell_apart(format!("warning:  {name} is probably truncated\n"));
		self.note(Code::DiskFull);
		Err(Stop)
	}

	/// Links and directories come last.
	fn finish_disk(&mut self) {
		let (how, quiet) = (self.work.how, self.work.quiet);
		if !self.links.is_empty() && !quiet {
			self.console.say("finishing deferred symbolic links:\n");
		}
		for link in std::mem::take(&mut self.links) {
			if link.finish(how, quiet, self.console) {
				self.work.place.note_link(&link.path);
			} else if cfg!(windows) {
				self.note(Code::Warning);
			}
		}
		let directories = std::mem::take(&mut self.directories);
		let code = disk::finish_all(directories, how, quiet, self.console);
		self.note(code);
	}

	/// The result of a test.
	fn sum_up(&mut self) {
		let archive = &self.archive.name;
		let tested = self.count - self.locked;
		let mut text = if self.worst != Code::Fine {
			let warning = if self.worst == Code::Warning { "warning-" } else { "" };
			format!("At least one {warning}error was detected in {archive}.\n")
		} else if tested == 0 {
			format!("Caution:  zero files tested in {archive}.\n")
		} else if self.work.everything && self.skipped + self.locked == 0 {
			format!("No errors detected in compressed data of {archive}.\n")
		} else {
			format!("No errors detected in {archive} for the {tested} file{} tested.\n", plural(tested))
		};
		for (count, reason) in [(self.skipped, "unsupported compression or encoding"), (self.locked, "incorrect password")] {
			if count > 0 {
				text += &format!("{count} file{} skipped because of {reason}.\n", plural(count));
			}
		}
		self.console.say(text);
	}

	fn result(&self) -> Code {
		if self.worst > Code::Warning {
			self.worst
		} else if self.count == 0 {
			if self.skipped > 0 { Code::Unsupported } else { Code::Nothing }
		} else if self.count == self.locked {
			Code::WrongPassword
		} else if self.skipped > 0 {
			Code::Unsupported
		} else if self.locked > 0 {
			Code::Warning
		} else {
			self.worst
		}
	}
}

enum Found {
	Header(u64, Box<Header>),
	/// There is something else, which was told.
	Nothing,
	/// The archive ends before. That was told, too.
	Cut,
}

enum Answer {
	Replace,
	Keep,
	Rename(String),
}
