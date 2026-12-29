//! What a command line of zip asks for.

use std::{fs, io::IsTerminal};

use super::{
	console::{Code, Console, Fault, read_number},
	filter::{Filter, Role},
	help,
	names::{self, Naming},
	syntax::{self, Arguments, Given, Id},
};
use crate::{moment::DosTime, pattern::Style};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
	Add,
	Update,
	Freshen,
	Delete,
	Copy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
	Store,
	Deflate,
	Bzip2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnds {
	ToCrlf,
	FromCrlf,
}

/// What `-d…` adds to the line of every entry.
#[derive(Clone, Copy, Default)]
pub struct Display {
	pub bytes: bool,
	pub counts: bool,
	pub size: bool,
	pub volume: bool,
	/// A dot for so many bytes.
	pub dot_size: Option<u64>,
	/// Dots for the archive as a whole.
	pub global_dots: bool,
}

pub struct LogFile {
	pub path: String,
	pub append: bool,
	pub everything: bool,
}

#[allow(clippy::struct_excessive_bools, reason = "each is an option of its own")]
pub struct Options {
	pub action: Action,
	/// The path of the archive to read, or `None` to write one to standard output.
	pub archive: Option<String>,
	/// Where the result goes, if not there.
	pub output: Option<String>,
	pub operands: Vec<String>,
	/// Operands with their options, for a message.
	pub written: Vec<String>,
	/// Names came or come from standard input, so that nothing else can.
	pub stdin_taken: bool,
	pub recurse: bool,
	/// Begin at the current directory, and let `filter` find the names (`-R`).
	pub from_here: bool,
	pub filter: Filter,
	pub style: Style,
	pub naming: Naming,
	pub directories: bool,
	pub symlinks: bool,
	pub fifos: bool,
	pub must_match: bool,
	#[cfg(windows)]
	pub only_archive_set: bool,
	#[cfg(windows)]
	pub clear_archive_bit: bool,
	pub from: Option<DosTime>,
	pub before: Option<DosTime>,
	pub method: Method,
	pub level: Option<u8>,
	pub stored_suffixes: Vec<String>,
	pub line_ends: Option<LineEnds>,
	pub extra_fields: bool,
	pub zip64: Option<bool>,
	pub password: Option<String>,
	pub sync: bool,
	pub difference: bool,
	/// Nothing to pack makes an empty archive, not an error.
	pub allow_empty: bool,
	pub move_files: bool,
	pub latest_time: bool,
	pub adjust: bool,
	pub junk_prefix: bool,
	pub entry_comments: bool,
	pub archive_comment: bool,
	pub test: bool,
	pub test_command: Option<String>,
	pub temporary: Option<String>,
	/// Only say what would be done; `false` is for the log alone.
	pub show_files: Option<bool>,
	pub display: Display,
	pub log: Option<LogFile>,
	pub quiet: bool,
	pub verbose: u32,
	pub warnings: Vec<&'static str>,
}

impl Options {
	/// No names were given, only an archive.
	pub fn is_archive_only(&self) -> bool {
		self.operands.is_empty() && !self.from_here
	}

	pub fn in_range(&self, time: DosTime) -> bool {
		self.from.is_none_or(|from| time >= from) && self.before.is_none_or(|before| time < before)
	}
}

pub enum Request {
	Work(Box<Options>),
	Say(String),
	ShowCommand(Vec<String>),
}

/// Suffixes of files that hardly get any smaller.
const STORED_SUFFIXES: &str = ".Z:.zip:.zoo:.arc:.lzh:.arj";
const DOT_SIZE: u64 = 10 << 20;

/// What the options add up to while they are read one by one.
struct Reading {
	options: Options,
	recurse_by_pattern: bool,
	names_from_stdin: bool,
	patterns: Vec<(Role, String)>,
	log_path: Option<String>,
	log_append: bool,
	log_everything: bool,
	output: Option<String>,
	suffixes: Option<String>,
	ask_password: bool,
	grow: bool,
}

/// `lines` reads standard input to its end, one name to a line. Tells `console`
/// if the archive goes to standard output.
pub fn read(
	environment: Option<&str>,
	args: &[String],
	stdout_is_terminal: bool,
	lines: impl FnOnce() -> Vec<String>,
	console: &mut Console,
) -> Result<Request, Fault> {
	if args.is_empty() && stdout_is_terminal {
		return Ok(Request::Say(help::USAGE.to_owned()));
	}
	if args == ["-v"] {
		return Ok(Request::Say(help::version()));
	}
	let mut all = environment.map(syntax::split_environment).unwrap_or_default();
	all.extend_from_slice(args);
	let Arguments { options: given, operands, dashes, written } = syntax::parse(&all).map_err(Fault::arguments)?;
	let mut reading = Reading::new();
	let mut show_command = false;
	for given in given {
		match given.id {
			Id::Help => return Ok(Request::Say(help::USAGE.to_owned())),
			Id::MoreHelp => return Ok(Request::Say(help::more())),
			Id::License => return Ok(Request::Say(help::LICENSE.to_owned())),
			Id::Version => return Ok(Request::Say(help::version())),
			Id::ShowOptions => return Ok(Request::Say(syntax::table())),
			Id::ShowCommand => show_command = true,
			_ => reading.apply(given)?,
		}
	}
	if show_command {
		return Ok(Request::ShowCommand(all));
	}
	if dashes == Some(0) {
		return Err(Fault::arguments("can't use -- before archive name"));
	}
	reading.finish(operands, written, stdout_is_terminal, lines, console).map(|options| Request::Work(Box::new(options)))
}

/// The names in a text, one to a line. Blank lines are not names.
pub fn names_in(text: &str) -> Vec<String> {
	text.split(['\n', '\r']).filter(|name| !name.is_empty()).map(str::to_owned).collect()
}

fn read_date(option: &str, text: &str) -> Result<DosTime, Fault> {
	DosTime::read_date(text).ok_or_else(|| {
		Fault::arguments(format!("invalid date entered for {option} option - use mmddyyyy or yyyy-mm-dd"))
	})
}

fn begins(word: &str, given: &str) -> bool {
	!given.is_empty() && word.to_ascii_lowercase().starts_with(&given.to_ascii_lowercase())
}

impl Reading {
	fn new() -> Self {
		let options = Options {
			action: Action::Add,
			archive: None,
			output: None,
			operands: Vec::new(),
			written: Vec::new(),
			stdin_taken: false,
			recurse: false,
			from_here: false,
			filter: Filter::default(),
			style: Style::default(),
			naming: Naming::default(),
			directories: true,
			symlinks: false,
			fifos: false,
			must_match: false,
			#[cfg(windows)]
			only_archive_set: false,
			#[cfg(windows)]
			clear_archive_bit: false,
			from: None,
			before: None,
			method: Method::Deflate,
			level: None,
			stored_suffixes: Vec::new(),
			line_ends: None,
			extra_fields: true,
			zip64: None,
			password: None,
			sync: false,
			difference: false,
			allow_empty: false,
			move_files: false,
			latest_time: false,
			adjust: false,
			junk_prefix: false,
			entry_comments: false,
			archive_comment: false,
			test: false,
			test_command: None,
			temporary: None,
			show_files: None,
			display: Display::default(),
			log: None,
			quiet: false,
			verbose: 0,
			warnings: Vec::new(),
		};
		Self {
			options,
			recurse_by_pattern: false,
			names_from_stdin: false,
			patterns: Vec::new(),
			log_path: None,
			log_append: false,
			log_everything: false,
			output: None,
			suffixes: None,
			ask_password: false,
			grow: false,
		}
	}

	fn act(&mut self, action: Action) -> Result<(), Fault> {
		if self.options.action != Action::Add {
			return Err(Fault::arguments("specify just one action"));
		}
		self.options.action = action;
		Ok(())
	}

	fn add_patterns(&mut self, role: Role, given: &str) -> Result<(), Fault> {
		let mut add = |text: &str| self.patterns.push((role, names::relative(text).to_owned()));
		let Some(path) = given.strip_prefix('@') else {
			add(given);
			return Ok(());
		};
		if path.is_empty() {
			return Err(Fault::arguments("missing file after @"));
		}
		let letter = match role {
			Role::Include => 'i',
			Role::Exclude => 'x',
			Role::Select => 'R',
		};
		let text = fs::read(path).map_err(|error| Fault::io(Code::Open, format!("{letter} pattern file '{given}'"), &error))?;
		names_in(&String::from_utf8_lossy(&text)).iter().for_each(|text| add(text));
		Ok(())
	}

	#[allow(clippy::too_many_lines, reason = "one arm for each option")]
	fn apply(&mut self, Given { id, value, negated }: Given) -> Result<(), Fault> {
		let on = !negated;
		let value = value.unwrap_or_default();
		let options = &mut self.options;
		match id {
			Id::Level(0) => (options.method, options.level) = (Method::Store, Some(0)),
			Id::Level(level) => options.level = Some(level),
			Id::AdjustSfx => options.adjust = true,
			#[cfg(windows)]
			Id::ArchiveClear => options.clear_archive_bit = true,
			// Directories may turn out empty then, and are made as needed anyway.
			#[cfg(windows)]
			Id::ArchiveSet => (options.only_archive_set, options.directories) = (true, false),
			Id::TempPath => options.temporary = Some(value),
			Id::EntryComments => options.entry_comments = true,
			Id::Delete => self.act(Action::Delete)?,
			Id::Update => self.act(Action::Update)?,
			Id::Freshen => self.act(Action::Freshen)?,
			Id::Copy => self.act(Action::Copy)?,
			Id::ShowBytes => options.display.bytes = on,
			Id::ShowCounts => options.display.counts = on,
			Id::ShowSize => options.display.size = on,
			Id::ShowVolume => options.display.volume = on,
			Id::ShowDots => {
				options.display.global_dots = false;
				options.display.dot_size = on.then(|| options.display.dot_size.unwrap_or(DOT_SIZE));
			},
			Id::GlobalDots => {
				options.display.global_dots = on;
				options.display.dot_size = on.then(|| options.display.dot_size.unwrap_or(DOT_SIZE));
			},
			Id::DotSize => {
				let size = if value.is_empty() { Some(DOT_SIZE) } else { read_number(&value) };
				let size = size.ok_or_else(|| Fault::arguments(format!("option -ds (--dot-size) has bad size:  '{value}'")))?;
				options.display.dot_size = Some(match size {
					0..0x400 => size.max(1) << 20,
					0x400..0x8000 => return Err(Fault::arguments(format!("dot size must be at least 32 KB:  '{value}'"))),
					_ => size,
				});
			},
			Id::NoDirEntries => options.directories = false,
			Id::Difference => (options.difference, options.allow_empty) = (true, true),
			Id::Encrypt => (self.ask_password, options.password) = (true, None),
			Id::Password => (self.ask_password, options.password) = (false, Some(value)),
			Id::Fix => return Err(Fault::new(Code::Unsupported, "-F and -FF (--fix, --fixfix) cannot repair archives here")),
			Id::SplitSize if value == "-" || read_number(&value) == Some(0) => {},
			Id::SplitSize | Id::SplitPause => {
				return Err(Fault::new(Code::Unsupported, "-s (--split-size) cannot create split archives here"));
			},
			Id::Fifo => options.fifos = on,
			Id::FileSync => options.sync = true,
			Id::Zip64 => options.zip64 = Some(on),
			Id::Grow => self.grow = true,
			Id::Include => {
				options.allow_empty = true;
				self.add_patterns(Role::Include, &value)?;
			},
			Id::Exclude => self.add_patterns(Role::Exclude, &value)?,
			Id::IgnoreCase => options.style.ignore_case = on,
			Id::NoWild => options.style.literal = true,
			Id::WildStopDirs => options.style.stop_at_slash = true,
			Id::JunkPaths => options.naming.junk_paths = true,
			Id::JunkSfx => options.junk_prefix = true,
			Id::DosNames => options.naming.dos = true,
			Id::ToCrlf => options.line_ends = Some(LineEnds::ToCrlf),
			Id::FromCrlf => options.line_ends = Some(LineEnds::FromCrlf),
			Id::LogPath => self.log_path = Some(names::with_slashes(&value).into_owned()),
			Id::LogAppend => self.log_append = on,
			Id::LogInfo => self.log_everything = on,
			Id::Move => options.move_files = true,
			Id::NotMustMatch => return Err(Fault::arguments("-mm not supported, Must_Match is -MM")),
			Id::MustMatch => options.must_match = true,
			Id::Suffixes => self.suffixes = Some(value),
			Id::LatestTime => options.latest_time = true,
			Id::OutputFile => self.output = Some(value),
			Id::Quiet => (options.quiet, options.verbose) = (true, options.verbose.saturating_sub(1)),
			Id::Verbose => (options.quiet, options.verbose) = (false, options.verbose + 1),
			Id::Recurse if self.recurse_by_pattern => return Err(Fault::arguments("do not specify both -r and -R")),
			Id::Recurse => options.recurse = true,
			Id::RecursePatterns if options.recurse => return Err(Fault::arguments("do not specify both -r and -R")),
			Id::RecursePatterns => self.recurse_by_pattern = true,
			Id::ShowFiles => options.show_files = Some(on),
			Id::FromDate => options.from = Some(read_date("-t", &value)?),
			Id::BeforeDate => options.before = Some(read_date("-tt", &value)?),
			Id::Test => options.test = true,
			Id::TestCommand => options.test_command = Some(value),
			Id::Unicode => match ["quit", "warn", "ignore", "no", "escape", "UTF8"].iter().find(|word| begins(word, &value)) {
				Some(word) => options.naming.escape |= *word == "escape",
				None => return Err(Fault::arguments("-UN (unicode) bad value")),
			},
			Id::ExtraFields => options.extra_fields = negated,
			Id::Symlinks => options.symlinks = true,
			Id::ArchiveComment => options.archive_comment = true,
			Id::Method => {
				options.method = match ["store", "deflate", "bzip2"].iter().position(|word| begins(word, &value)) {
					Some(0) => Method::Store,
					Some(1) => Method::Deflate,
					Some(_) => Method::Bzip2,
					None => {
						let about = "Option -Z (--compression-method) knows store, deflate and bzip2, not";
						return Err(Fault::arguments(format!("{about} '{value}'")));
					},
				};
			},
			Id::NamesStdin => self.names_from_stdin = true,
			Id::Nothing | Id::Help | Id::MoreHelp | Id::License | Id::Version | Id::ShowOptions | Id::ShowCommand => {},
		}
		Ok(())
	}

	fn finish(
		mut self,
		operands: Vec<String>,
		mut written: Vec<String>,
		stdout_is_terminal: bool,
		lines: impl FnOnce() -> Vec<String>,
		console: &mut Console,
	) -> Result<Options, Fault> {
		let mut operands = operands.into_iter();
		let archive = operands.next();
		written.extend(archive.clone());
		let is_filter = archive.is_none();
		let to_stdout = archive.as_deref().is_none_or(|archive| archive == "-");
		if to_stdout && stdout_is_terminal {
			return Err(Fault::arguments("cannot write zip file to terminal"));
		}
		if to_stdout {
			console.move_to_stderr();
		}
		self.options.written = written;
		self.options.archive = archive.filter(|_| !to_stdout).map(|archive| names::archive(&archive, self.options.adjust));

		let mut names = Vec::new();
		if self.names_from_stdin {
			if is_filter {
				return Err(Fault::arguments("can't use - and -@ together"));
			}
			names = lines();
		}
		names.extend(operands);
		let options = &mut self.options;
		options.stdin_taken = self.names_from_stdin || is_filter;
		if self.recurse_by_pattern {
			names.iter().try_for_each(|pattern| self.add_patterns(Role::Select, pattern))?;
			self.options.from_here = !names.is_empty();
			self.options.recurse = true;
		} else if is_filter {
			self.options.operands = vec!["-".to_owned()];
		} else {
			self.options.operands = names;
		}
		self.check(to_stdout)?;

		let options = &mut self.options;
		if self.ask_password {
			options.password = Some(ask_password()?);
		}
		if options.password.as_deref() == Some("") {
			return Err(Fault::arguments("zero length password not allowed"));
		}
		options.filter = Filter::new(std::mem::take(&mut self.patterns), options.style);
		options.log = self.log_path.map(|path| LogFile { path, append: self.log_append, everything: self.log_everything });
		if options.verbose > 0 && options.display.dot_size.is_none() {
			options.display.dot_size = Some(DOT_SIZE);
		}
		Ok(self.options)
	}

	/// What goes together, and what is left out because it does not.
	fn check(&mut self, to_stdout: bool) -> Result<(), Fault> {
		let options = &mut self.options;
		let refuse = |about: &str| Err(Fault::arguments(about));
		options.output = self.output.take().map(|output| names::archive(&output, options.adjust));
		if options.output.is_some() && options.is_archive_only() {
			options.action = Action::Copy;
		}
		if let Some(output) = &options.output {
			if options.archive.as_ref() == Some(output) {
				return refuse(&format!("--out path must be different than in path: {output}"));
			}
		} else if options.action == Action::Copy && options.show_files.is_none() {
			return refuse("-U (--copy) requires -O (--out)");
		} else if options.difference {
			return refuse("-DF (--diff) requires -O (--out)");
		}
		if options.difference && matches!(options.action, Action::Copy | Action::Delete) {
			return refuse("can't use --diff (-DF) with -d or -U");
		}
		let takes_all = matches!(options.action, Action::Copy | Action::Update | Action::Freshen);
		if options.is_archive_only() && !takes_all && (self.recurse_by_pattern || !self.patterns.is_empty()) {
			return refuse("nothing to select from");
		}
		if options.sync && (options.action != Action::Add || self.grow) {
			return refuse("can't use -d, -f, -u, -U, or -g with filesync -FS");
		}
		if to_stdout && (options.action != Action::Add || self.grow) {
			return refuse("can't use -d, -f, -u, -U, or -g on stdout");
		}
		if self.names_from_stdin && options.operands.iter().any(|name| name == "-") {
			return refuse("can't read input (-) and filenames (-@) both from stdin");
		}

		let packs = options.method != Method::Deflate || options.password.is_some() || self.ask_password;
		let more = options.move_files || options.recurse || options.entry_comments || options.archive_comment;
		if matches!(options.action, Action::Delete | Action::Copy) && (packs || more) {
			options.warnings.push(if options.action == Action::Delete {
				"invalid option(s) used with -d; ignored."
			} else {
				"can't set method, move, recurse, or comments with copy mode."
			});
			(options.move_files, options.recurse) = (false, false);
			(options.entry_comments, options.archive_comment) = (false, false);
			(options.password, self.ask_password) = (None, false);
		}
		if options.symlinks && options.naming.dos {
			options.warnings.push("can't use -y with -k, -y ignored");
			options.symlinks = false;
		}
		if options.test && to_stdout {
			options.warnings.push("can't use -T on stdout, -T ignored");
			options.test = false;
		}
		let suffixes = self.suffixes.as_deref().unwrap_or(STORED_SUFFIXES);
		if options.level != Some(9) {
			options.stored_suffixes =
				suffixes.split([':', ';']).filter(|suffix| !suffix.is_empty()).map(str::to_lowercase).collect();
		}
		Ok(())
	}
}

fn ask_password() -> Result<String, Fault> {
	if !std::io::stderr().is_terminal() {
		return Err(Fault::arguments("stderr is not a tty"));
	}
	let ask = |prompt: &str| {
		rpassword::prompt_password(prompt).map_err(|error| Fault::arguments(format!("was getting encryption password: {error}")))
	};
	let password = ask("Enter password: ")?;
	if !password.is_empty() && ask("Verify password: ")? != password {
		return Err(Fault::arguments("password verification failed"));
	}
	Ok(password)
}
