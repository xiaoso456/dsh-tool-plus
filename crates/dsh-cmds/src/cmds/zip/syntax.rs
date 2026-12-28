//! Command lines read the way zip reads them, which is not the way of `getopt`:
//! short options of one or two letters, `-` behind an option to turn it off, and
//! lists that go on until the next option or an `@`.

use std::fmt::Write;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Id {
	Level(u8),
	AdjustSfx,
	#[cfg(windows)]
	ArchiveClear,
	#[cfg(windows)]
	ArchiveSet,
	TempPath,
	EntryComments,
	Delete,
	ShowBytes,
	ShowCounts,
	ShowDots,
	GlobalDots,
	DotSize,
	ShowSize,
	ShowVolume,
	NoDirEntries,
	Difference,
	Encrypt,
	Fix,
	Fifo,
	FileSync,
	Freshen,
	Zip64,
	Grow,
	Help,
	MoreHelp,
	Include,
	IgnoreCase,
	JunkPaths,
	JunkSfx,
	DosNames,
	ToCrlf,
	FromCrlf,
	LogPath,
	LogAppend,
	LogInfo,
	License,
	Move,
	NotMustMatch,
	MustMatch,
	Suffixes,
	NoWild,
	LatestTime,
	OutputFile,
	Password,
	Quiet,
	Recurse,
	RecursePatterns,
	SplitSize,
	SplitPause,
	ShowCommand,
	ShowFiles,
	ShowOptions,
	FromDate,
	BeforeDate,
	Test,
	TestCommand,
	Update,
	Copy,
	Unicode,
	Verbose,
	Version,
	WildStopDirs,
	Exclude,
	ExtraFields,
	Symlinks,
	ArchiveComment,
	Method,
	NamesStdin,
	/// Changes nothing here: it asks for what is done anyway, or concerns only
	/// options that are not supported.
	Nothing,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Takes {
	Nothing,
	/// Nothing, and a `-` behind it turns it off.
	Switch,
	Value,
	List,
}

struct Definition {
	short: &'static str,
	long: &'static str,
	id: Id,
	takes: Takes,
	about: &'static str,
}

const fn define(short: &'static str, long: &'static str, id: Id, takes: Takes, about: &'static str) -> Definition {
	Definition { short, long, id, takes, about }
}

use Takes::{List, Nothing, Switch, Value};

const DEFINITIONS: &[Definition] = &[
	define("0", "store", Id::Level(0), Nothing, "store"),
	define("1", "compress-1", Id::Level(1), Nothing, "compress 1"),
	define("2", "compress-2", Id::Level(2), Nothing, "compress 2"),
	define("3", "compress-3", Id::Level(3), Nothing, "compress 3"),
	define("4", "compress-4", Id::Level(4), Nothing, "compress 4"),
	define("5", "compress-5", Id::Level(5), Nothing, "compress 5"),
	define("6", "compress-6", Id::Level(6), Nothing, "compress 6"),
	define("7", "compress-7", Id::Level(7), Nothing, "compress 7"),
	define("8", "compress-8", Id::Level(8), Nothing, "compress 8"),
	define("9", "compress-9", Id::Level(9), Nothing, "compress 9"),
	define("A", "adjust-sfx", Id::AdjustSfx, Nothing, "adjust self extractor offsets"),
	#[cfg(windows)]
	define("AC", "archive-clear", Id::ArchiveClear, Nothing, "clear archive bit of included files"),
	#[cfg(windows)]
	define("AS", "archive-set", Id::ArchiveSet, Nothing, "include only files with archive bit set"),
	define("b", "temp-path", Id::TempPath, Value, "dir to use for temp archive"),
	define("c", "entry-comments", Id::EntryComments, Nothing, "add comments for each entry"),
	define("d", "delete", Id::Delete, Nothing, "delete entries from archive"),
	define("db", "display-bytes", Id::ShowBytes, Switch, "display running bytes"),
	define("dc", "display-counts", Id::ShowCounts, Switch, "display running file count"),
	define("dd", "display-dots", Id::ShowDots, Switch, "display dots as process each file"),
	define("dg", "display-globaldots", Id::GlobalDots, Switch, "display dots for archive instead of files"),
	define("ds", "dot-size", Id::DotSize, Value, "set progress dot size - default 10M bytes"),
	define("du", "display-usize", Id::ShowSize, Switch, "display uncompressed size in bytes"),
	define("dv", "display-volume", Id::ShowVolume, Switch, "display volume (disk) number"),
	define("D", "no-dir-entries", Id::NoDirEntries, Nothing, "no entries for dirs themselves (-x */)"),
	define("DF", "difference-archive", Id::Difference, Nothing, "create diff archive with changed/new files"),
	define("e", "encrypt", Id::Encrypt, Nothing, "encrypt entries, ask for password"),
	define("F", "fix", Id::Fix, Nothing, "fix mostly intact archive (not supported)"),
	define("FF", "fixfix", Id::Fix, Nothing, "try harder to fix archive (not supported)"),
	define("FI", "fifo", Id::Fifo, Switch, "read Unix FIFO (zip will wait on open pipe)"),
	define("FS", "filesync", Id::FileSync, Nothing, "add/delete entries to make archive match OS"),
	define("f", "freshen", Id::Freshen, Nothing, "freshen existing archive entries"),
	define("fd", "force-descriptors", Id::Nothing, Nothing, "force data descriptors (no effect)"),
	define("fz", "force-zip64", Id::Zip64, Switch, "force use of Zip64 format, negate prevents"),
	define("g", "grow", Id::Grow, Nothing, "grow existing archive instead of replace"),
	define("h", "help", Id::Help, Nothing, "help"),
	define("H", "", Id::Help, Nothing, "help"),
	define("?", "", Id::Help, Nothing, "help"),
	define("h2", "more-help", Id::MoreHelp, Nothing, "extended help"),
	define("i", "include", Id::Include, List, "include only files matching patterns"),
	define("ic", "ignore-case", Id::IgnoreCase, Switch, "ignore case when matching archive entries"),
	define("j", "junk-paths", Id::JunkPaths, Nothing, "strip paths and just store file names"),
	define("J", "junk-sfx", Id::JunkSfx, Nothing, "strip self extractor from archive"),
	define("k", "DOS-names", Id::DosNames, Nothing, "force use of 8.3 DOS names"),
	define("l", "to-crlf", Id::ToCrlf, Nothing, "convert text file line ends - LF->CRLF"),
	define("ll", "from-crlf", Id::FromCrlf, Nothing, "convert text file line ends - CRLF->LF"),
	define("lf", "logfile-path", Id::LogPath, Value, "log to log file at path (default overwrite)"),
	define("la", "log-append", Id::LogAppend, Switch, "append to existing log file"),
	define("li", "log-info", Id::LogInfo, Switch, "include informational messages in log"),
	define("L", "license", Id::License, Nothing, "display license"),
	define("m", "move", Id::Move, Nothing, "add files to archive then delete files"),
	define("mm", "", Id::NotMustMatch, Nothing, "not used"),
	define("MM", "must-match", Id::MustMatch, Nothing, "error if in file not matched/not readable"),
	define("n", "suffixes", Id::Suffixes, Value, "suffixes to not compress: .gz:.zip"),
	define("nw", "no-wild", Id::NoWild, Nothing, "no wildcards during add or update"),
	define("o", "latest-time", Id::LatestTime, Nothing, "use latest entry time as archive time"),
	define("O", "output-file", Id::OutputFile, Value, "set out zipfile different than in zipfile"),
	define("p", "paths", Id::Nothing, Nothing, "store paths"),
	define("P", "password", Id::Password, Value, "encrypt entries, option value is password"),
	define("q", "quiet", Id::Quiet, Nothing, "quiet"),
	define("r", "recurse-paths", Id::Recurse, Nothing, "recurse down listed paths"),
	define("R", "recurse-patterns", Id::RecursePatterns, Nothing, "recurse current dir and match patterns"),
	define("RE", "regex", Id::Nothing, Nothing, "allow [list] matching (always on)"),
	define("s", "split-size", Id::SplitSize, Value, "set split size (only 0, no splits)"),
	define("sp", "split-pause", Id::SplitPause, Nothing, "pause while splitting (not supported)"),
	define("sv", "split-verbose", Id::Nothing, Nothing, "be verbose about creating splits"),
	define("sb", "split-bell", Id::Nothing, Nothing, "when pause for next split ring bell"),
	define("sc", "show-command", Id::ShowCommand, Nothing, "show command line"),
	define("sd", "show-debug", Id::Nothing, Nothing, "show debug (no effect)"),
	define("sf", "show-files", Id::ShowFiles, Switch, "show files to operate on and exit"),
	define("so", "show-options", Id::ShowOptions, Nothing, "show options"),
	define("su", "show-unicode", Id::ShowFiles, Switch, "same as -sf"),
	define("sU", "show-just-unicode", Id::ShowFiles, Switch, "same as -sf"),
	define("S", "", Id::Nothing, Nothing, "include system and hidden (always done)"),
	define("t", "from-date", Id::FromDate, Value, "exclude before date"),
	define("tt", "before-date", Id::BeforeDate, Value, "include before date"),
	define("T", "test", Id::Test, Nothing, "test updates before replacing archive"),
	define("TT", "unzip-command", Id::TestCommand, Value, "unzip command to use, name is added to end"),
	define("u", "update", Id::Update, Nothing, "update existing entries and add new"),
	define("U", "copy-entries", Id::Copy, Nothing, "select from archive instead of file system"),
	define("UN", "unicode", Id::Unicode, Value, "UN=quit, warn, ignore, no, escape"),
	define("v", "verbose", Id::Verbose, Nothing, "display additional information"),
	define("", "version", Id::Version, Nothing, "show version information"),
	define("ws", "wild-stop-dirs", Id::WildStopDirs, Nothing, "* stops at /, ** includes any /"),
	define("x", "exclude", Id::Exclude, List, "exclude files matching patterns"),
	define("X", "strip-extra", Id::ExtraFields, Switch, "do not store extra fields"),
	define("y", "symlinks", Id::Symlinks, Nothing, "store symbolic links"),
	define("z", "archive-comment", Id::ArchiveComment, Nothing, "ask for archive comment"),
	define("Z", "compression-method", Id::Method, Value, "compression method"),
	define("@", "names-stdin", Id::NamesStdin, Nothing, "get file names from stdin, one per line"),
];

/// The table that `-so` shows.
pub fn table() -> String {
	let mut text = String::from("available options:\n");
	let mut row = |short: &str, long: &str, value: &str, negatable: &str, about: &str| {
		let _ = writeln!(text, " {short:<2}  {long:<18} {value:<4} {negatable:<3} {about:<30}");
	};
	row("sh", "long", "val", "neg", "description");
	row("--", "----", "---", "---", "-----------");
	for option in DEFINITIONS {
		let (value, negatable) = match option.takes {
			Nothing => ("", ""),
			Switch => ("", "neg"),
			Value => ("req", ""),
			List => ("list", ""),
		};
		row(option.short, option.long, value, negatable, option.about);
	}
	text
}

#[derive(Debug, PartialEq, Eq)]
pub struct Given {
	pub id: Id,
	pub value: Option<String>,
	pub negated: bool,
}

#[derive(Debug, Default)]
pub struct Arguments {
	pub options: Vec<Given>,
	pub operands: Vec<String>,
	/// How many operands stood before `--`, if it was there.
	pub dashes: Option<usize>,
	/// The options with their values, as written.
	pub written: Vec<String>,
}

struct Reader<'a> {
	rest: std::iter::Peekable<std::slice::Iter<'a, String>>,
	found: Arguments,
}

pub fn parse(args: &[String]) -> Result<Arguments, String> {
	let mut reader = Reader { rest: args.iter().peekable(), found: Arguments::default() };
	while let Some(arg) = reader.rest.next() {
		if arg == "--" {
			reader.found.dashes = Some(reader.found.operands.len());
			reader.found.operands.extend(reader.rest.by_ref().cloned());
		} else if let Some(long) = arg.strip_prefix("--") {
			reader.found.written.push(arg.clone());
			reader.long(long)?;
		} else if let Some(letters) = arg.strip_prefix('-').filter(|letters| !letters.is_empty()) {
			reader.found.written.push(arg.clone());
			reader.short(letters)?;
		} else {
			reader.found.operands.push(arg.clone());
		}
	}
	Ok(reader.found)
}

impl Reader<'_> {
	fn short(&mut self, mut letters: &str) -> Result<(), String> {
		while let Some(first) = letters.chars().next() {
			let two = letters.get(..2).and_then(|name| DEFINITIONS.iter().find(|option| option.short == name));
			let one = &letters[..first.len_utf8()];
			let option = two.or_else(|| DEFINITIONS.iter().find(|option| option.short == one));
			let Some(option) = option else {
				return Err(format!("short option '{first}' not supported"));
			};
			letters = &letters[option.short.len()..];
			let shown = || format!("'{}' ({})", option.short, option.about);
			let mut negated = false;
			if let Some(rest) = letters.strip_prefix('-') {
				match option.takes {
					Nothing => return Err(format!("option {} not negatable", shown())),
					Switch => (letters, negated) = (rest, true),
					Value | List => {},
				}
			}
			if matches!(option.takes, Nothing | Switch) {
				self.found.options.push(Given { id: option.id, value: None, negated });
				continue;
			}
			let attached = (!letters.is_empty()).then(|| letters.strip_prefix('=').unwrap_or(letters));
			return self.values(option, attached, &shown());
		}
		Ok(())
	}

	fn long(&mut self, given: &str) -> Result<(), String> {
		let (name, attached) = given.split_once('=').map_or((given, None), |(name, value)| (name, Some(value)));
		let (name, negated) = name.strip_suffix('-').map_or((name, false), |name| (name, true));
		let option = match DEFINITIONS.iter().find(|option| option.long == name && !name.is_empty()) {
			Some(exact) => exact,
			None => {
				let mut candidates = DEFINITIONS.iter().filter(|option| !option.long.is_empty() && option.long.starts_with(name));
				match (candidates.next(), candidates.next()) {
					(Some(only), None) => only,
					(Some(_), Some(_)) => return Err(format!("long option '{name}' ambiguous")),
					(None, _) => return Err(format!("long option '{name}' not supported")),
				}
			},
		};
		let shown = format!("'{}' ({})", option.long, option.about);
		if negated && option.takes != Switch {
			return Err(format!("option {shown} not negatable"));
		}
		if matches!(option.takes, Value | List) {
			return self.values(option, attached, &shown);
		}
		if attached.is_some() {
			return Err(format!("option {shown} does not allow a value"));
		}
		self.found.options.push(Given { id: option.id, value: None, negated });
		Ok(())
	}

	fn values(&mut self, option: &Definition, attached: Option<&str>, shown: &str) -> Result<(), String> {
		let mut add = |value: &str| self.found.options.push(Given { id: option.id, value: Some(value.to_owned()), negated: false });
		if let Some(value) = attached {
			add(value);
			return Ok(());
		}
		let Some(first) = self.rest.next() else {
			return Err(format!("option {shown} requires a value"));
		};
		add(first);
		self.found.written.push(first.clone());
		if option.takes == List {
			while let Some(value) = self.rest.next_if(|next| !next.starts_with('-')) {
				self.found.written.push(value.clone());
				if value == "@" {
					break;
				}
				add(value);
			}
		}
		Ok(())
	}
}

/// The options that the environment gives, split at blanks; `"` keeps some together.
pub fn split_environment(text: &str) -> Vec<String> {
	let mut words = Vec::new();
	let mut rest = text.trim_start();
	while !rest.is_empty() {
		let (word, after) = match rest.strip_prefix('"') {
			Some(quoted) => quoted.split_once('"').unwrap_or((quoted, "")),
			None => rest.split_at(rest.find(char::is_whitespace).unwrap_or(rest.len())),
		};
		words.push(word.to_owned());
		rest = after.trim_start();
	}
	words
}
