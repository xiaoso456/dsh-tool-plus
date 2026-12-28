//! The command line of `tree`.

use std::path::PathBuf;

use super::{
	charset::{self, Indent},
	columns::{Selection, SizeUnit},
	help,
	hyperlink::Hyperlinks,
	names::{Names, Unprintable, locale_is_utf8},
	order::{Group, Key, Order},
	pattern::Pattern,
	scope::Sought,
	walk::{Choice, Rules},
};

/// The name of the page that `-R` writes into directories.
pub const PAGE: &str = "00Tree.html";

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Format {
	#[default]
	Text,
	Html,
	Xml,
	Json,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Colors {
	Never,
	Always,
	/// By the terminal and the environment.
	Automatic,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Input {
	Disk,
	Paths,
	Tabs,
}

/// What a page is made of besides the tree.
#[derive(Default)]
pub struct Page {
	pub base: String,
	/// The base stands for the operand, not for the directory it is in.
	pub base_is_operand: bool,
	pub title: Option<String>,
	pub links: bool,
	pub intro: Option<PathBuf>,
	pub outro: Option<PathBuf>,
}

pub struct Options {
	pub operands: Vec<String>,
	pub input: Input,
	/// `--fflinks`
	pub input_has_links: bool,
	pub hidden: bool,
	pub choice: Choice,
	pub rules: Rules,
	pub order: Order,
	pub columns: Selection,
	pub format: Format,
	pub page: Page,
	/// `-R`
	pub rerun: bool,
	pub report: bool,
	pub full_paths: bool,
	pub classify: bool,
	pub columns_first: bool,
	pub names: Names,
	pub charset: String,
	/// Nothing with `-i`.
	pub indent: Option<Indent>,
	pub colors: Colors,
	pub hyperlinks: Option<Hyperlinks>,
	pub output: Option<PathBuf>,
}

pub enum Request {
	Work(Box<Options>),
	Say(String),
}

/// Options without a value, as given.
#[derive(Default)]
struct Switches {
	all: bool,
	directories: bool,
	follow: bool,
	full: bool,
	one_file_system: bool,
	rerun: bool,
	ignore_case: bool,
	match_directories: bool,
	columns_first: bool,
	prune: bool,
	gitignore: bool,
	notes: bool,
	no_report: bool,
	condense: bool,
	question_marks: bool,
	raw: bool,
	quote: bool,
	permissions: bool,
	user: bool,
	group: bool,
	size: bool,
	binary: bool,
	decimal: bool,
	sum: bool,
	date: bool,
	classify: bool,
	inode: bool,
	device: bool,
	reverse: bool,
	no_lines: bool,
	no_colors: bool,
	colors: bool,
	no_links: bool,
	hyperlinks: bool,
	from_paths: bool,
	from_tabs: bool,
	input_links: bool,
}

impl Switches {
	/// The switch of an option, by its letter or long name.
	fn get(&mut self, option: &str) -> Option<&mut bool> {
		Some(match option {
			"a" => &mut self.all,
			"d" => &mut self.directories,
			"l" => &mut self.follow,
			"f" => &mut self.full,
			"x" => &mut self.one_file_system,
			"R" => &mut self.rerun,
			"q" => &mut self.question_marks,
			"N" => &mut self.raw,
			"Q" => &mut self.quote,
			"p" => &mut self.permissions,
			"u" => &mut self.user,
			"g" => &mut self.group,
			"s" => &mut self.size,
			"h" => &mut self.binary,
			"D" => &mut self.date,
			"F" => &mut self.classify,
			"r" => &mut self.reverse,
			"i" => &mut self.no_lines,
			"n" => &mut self.no_colors,
			"C" => &mut self.colors,
			"gitignore" => &mut self.gitignore,
			"ignore-case" => &mut self.ignore_case,
			"matchdirs" => &mut self.match_directories,
			"metafirst" => &mut self.columns_first,
			"prune" => &mut self.prune,
			"info" => &mut self.notes,
			"noreport" => &mut self.no_report,
			"condense" => &mut self.condense,
			"si" => &mut self.decimal,
			"du" => &mut self.sum,
			"inodes" => &mut self.inode,
			"device" => &mut self.device,
			"nolinks" => &mut self.no_links,
			"hyperlink" => &mut self.hyperlinks,
			"fromfile" => &mut self.from_paths,
			"fromtabfile" => &mut self.from_tabs,
			"fflinks" => &mut self.input_links,
			_ => return None,
		})
	}
}

/// Options with a value, as given.
#[derive(Default)]
struct Values {
	depth: Option<usize>,
	include: Vec<String>,
	exclude: Vec<String>,
	file_limit: Option<usize>,
	git_files: Vec<PathBuf>,
	notes_file: Option<PathBuf>,
	charset: Option<String>,
	date_format: Option<String>,
	compress: i64,
	base: String,
	title: Option<String>,
	intro: Option<PathBuf>,
	outro: Option<PathBuf>,
	scheme: Option<String>,
	authority: Option<String>,
	output: Option<PathBuf>,
}

#[derive(Default)]
struct CommandLine {
	switches: Switches,
	values: Values,
	key: Key,
	group: Option<Group>,
	format: Format,
	/// `--opt-toggle`: a switch given twice is off again.
	toggle: bool,
	operands: Vec<String>,
}

const LONG_WITH_VALUE: [&str; 11] =
	["gitfile", "infofile", "hintro", "houtro", "sort", "filelimit", "charset", "timefmt", "scheme", "authority", "compress"];

pub fn read(args: &[String]) -> Result<Request, String> {
	let mut line = CommandLine::default();
	let mut args = args.iter().cloned();
	while let Some(arg) = args.next() {
		match arg.strip_prefix('-') {
			None | Some("") => line.operands.push(arg),
			Some("-") => line.operands.extend(args.by_ref()),
			Some("-help") => return Ok(Request::Say(help::text())),
			Some("-version") => return Ok(Request::Say(help::version())),
			Some(rest) => match rest.strip_prefix('-') {
				Some(long) => line.long(long, &mut args)?,
				None => line.letters(rest, &mut args)?,
			},
		}
	}
	line.settle().map(|options| Request::Work(Box::new(options)))
}

fn unsupported(option: &str, why: &str) -> String {
	format!("option {option} is not supported{why}")
}

impl CommandLine {
	fn switch(&mut self, option: &str) -> bool {
		let toggle = self.toggle;
		self.switches.get(option).map(|switch| *switch = !(toggle && *switch)).is_some()
	}

	fn letters(&mut self, letters: &str, args: &mut impl Iterator<Item = String>) -> Result<(), String> {
		let mut rest = letters.chars();
		while let Some(letter) = rest.next() {
			let mut value = || args.next().ok_or_else(|| format!("Missing argument to -{letter} option."));
			match letter {
				'L' => {
					// The number may follow at once, with more letters behind it.
					let digits = rest.as_str().bytes().take_while(u8::is_ascii_digit).count();
					let level = if digits > 0 { rest.as_str()[..digits].to_owned() } else { value()? };
					rest = rest.as_str()[digits..].chars();
					let level = number(&level).filter(|level| *level > 0);
					let level = level.ok_or("Invalid level, must be greater than 0.")?;
					self.values.depth = Some(usize::try_from(level).unwrap_or(usize::MAX));
				},
				'P' => self.values.include.push(value()?),
				'I' => self.values.exclude.push(value()?),
				'o' => self.values.output = Some(value()?.into()),
				'T' => self.values.title = Some(value()?),
				'H' => {
					self.values.base = value()?;
					self.format = Format::Html;
				},
				'X' => self.format = Format::Xml,
				'J' => self.format = Format::Json,
				'A' => self.values.charset = Some("ANSI".to_owned()),
				'S' => self.values.charset = Some("IBM437".to_owned()),
				'v' => self.key = Key::Version,
				't' => self.key = Key::Modified,
				'c' => self.key = Key::Changed,
				'U' => self.key = Key::None,
				'u' | 'g' if cfg!(windows) => return Err(unsupported(&format!("-{letter}"), " on Windows")),
				_ if self.switch(letter.encode_utf8(&mut [0; 4])) => {},
				_ => return Err(format!("Invalid argument -`{letter}'.\n{}", help::USAGE)),
			}
		}
		Ok(())
	}

	fn long(&mut self, option: &str, args: &mut impl Iterator<Item = String>) -> Result<(), String> {
		let (name, value) = option.split_once('=').map_or((option, None), |(name, value)| (name, Some(value)));
		if LONG_WITH_VALUE.contains(&name) {
			let value = match value {
				Some("") => return Err(self.missing(name, "=")),
				Some(value) => value.to_owned(),
				None => args.next().ok_or_else(|| self.missing(name, ""))?,
			};
			return self.value(name, value);
		}
		match option {
			"opt-toggle" => self.toggle = true,
			"dirsfirst" => self.group = Some(Group::DirectoriesFirst),
			"filesfirst" => self.group = Some(Group::FilesFirst),
			"acl" | "selinux" => return Err(unsupported(&format!("--{option}"), "")),
			// One letter is not a long name.
			_ if option.len() > 1 && self.switch(option) => {},
			_ => return Err(format!("Invalid argument `--{option}'.\n{}", help::USAGE)),
		}
		Ok(())
	}

	fn missing(&self, name: &str, equals: &str) -> String {
		let names = match name {
			"charset" => charset::names().fold("\nValid charsets include:".to_owned(), |list, name| list + "\n  " + name),
			_ => String::new(),
		};
		format!("Missing argument to --{name}{equals}{names}")
	}

	fn value(&mut self, name: &str, value: String) -> Result<(), String> {
		let values = &mut self.values;
		match name {
			"gitfile" => values.git_files.push(value.into()),
			"infofile" => values.notes_file = Some(value.into()),
			"hintro" => values.intro = Some(value.into()),
			"houtro" => values.outro = Some(value.into()),
			"filelimit" => {
				values.file_limit = number(&value).and_then(|limit| usize::try_from(limit).ok()).filter(|limit| *limit > 0);
			},
			"charset" => values.charset = Some(value),
			"timefmt" => values.date_format = Some(value),
			"scheme" => values.scheme = Some(value),
			"authority" => values.authority = Some(value),
			"compress" => values.compress = number(&value).unwrap_or_default(),
			_ => {
				self.key = match value.to_ascii_lowercase().as_str() {
					"name" => Key::Name,
					"version" => Key::Version,
					"size" => Key::Size,
					"mtime" => Key::Modified,
					"ctime" => Key::Changed,
					"none" => Key::None,
					_ => {
						let known = "name,version,size,mtime,ctime,none";
						return Err(format!("Sort type '{value}' not valid, should be one of:\n{known}"));
					},
				};
			},
		}
		Ok(())
	}

	fn settle(self) -> Result<Options, String> {
		let Self { switches, values, .. } = self;
		let patterns = |texts: &[String]| {
			texts.iter().flat_map(|text| Pattern::alternatives(text, switches.ignore_case)).collect::<Vec<_>>()
		};
		let utf8 = locale_is_utf8();
		let environment = || std::env::var("TREE_CHARSET").ok().filter(|charset| !charset.is_empty());
		let base_is_operand = values.base.len() > 1 && values.base.starts_with('-');
		Ok(Options {
			input: match (switches.from_tabs, switches.from_paths) {
				(true, _) => Input::Tabs,
				(_, true) => Input::Paths,
				_ => Input::Disk,
			},
			input_has_links: switches.input_links,
			hidden: switches.all,
			choice: Choice {
				include: patterns(&values.include),
				exclude: patterns(&values.exclude),
				include_directories: switches.match_directories,
				directories_only: switches.directories,
				follow: switches.follow,
				one_file_system: switches.one_file_system,
				depth: values.depth,
				file_limit: values.file_limit,
				prune: switches.prune,
				condense: switches.condense,
				sum: switches.sum,
				skip: switches.rerun.then_some(PAGE),
			},
			rules: Rules {
				sought: Sought { ignores: switches.gitignore || !values.git_files.is_empty(), notes: switches.notes || values.notes_file.is_some() },
				ignores: values.git_files,
				notes: values.notes_file,
			},
			order: Order { key: self.key, reverse: switches.reverse, group: self.group },
			columns: Selection {
				inode: switches.inode,
				device: switches.device,
				permissions: switches.permissions,
				user: switches.user,
				group: switches.group,
				size: if switches.decimal {
					Some(SizeUnit::Decimal)
				} else if switches.binary {
					Some(SizeUnit::Binary)
				} else {
					(switches.size || switches.sum).then_some(SizeUnit::Bytes)
				},
				date: switches.date || values.date_format.is_some(),
				date_format: values.date_format,
				changed: self.key == Key::Changed,
			},
			format: self.format,
			page: Page {
				base: values.base[usize::from(base_is_operand)..].to_owned(),
				base_is_operand,
				title: values.title,
				links: !switches.no_links,
				intro: values.intro,
				outro: values.outro,
			},
			rerun: switches.rerun && values.depth.is_some(),
			report: !switches.no_report,
			full_paths: switches.full,
			// Among nothing but directories it would say nothing.
			classify: switches.classify && !switches.directories,
			columns_first: switches.columns_first,
			names: Names {
				unprintable: match (switches.raw, switches.question_marks) {
					(true, _) => Unprintable::Raw,
					(_, true) => Unprintable::Hidden,
					_ => Unprintable::Escaped,
				},
				quoted: switches.quote,
				utf8,
			},
			// Documents are in UTF-8 wherever they are made.
			charset: values.charset.or_else(environment).unwrap_or_else(|| {
				if utf8 || self.format != Format::Text { "UTF-8" } else { "US-ASCII" }.to_owned()
			}),
			indent: Indent::compressed(values.compress).filter(|_| !switches.no_lines),
			colors: match (switches.colors, switches.no_colors) {
				(true, _) => Colors::Always,
				(_, true) => Colors::Never,
				_ => Colors::Automatic,
			},
			hyperlinks: switches
				.hyperlinks
				.then(|| Hyperlinks::new(values.scheme.as_deref(), values.authority.as_deref())),
			output: values.output,
			operands: if self.operands.is_empty() { vec![".".to_owned()] } else { self.operands },
		})
	}
}

/// The number at the start of a text.
fn number(text: &str) -> Option<i64> {
	let digits = text.strip_prefix('-').unwrap_or(text);
	let length = text.len() - digits.len() + digits.bytes().take_while(u8::is_ascii_digit).count();
	match text[..length].parse() {
		Ok(number) => Some(number),
		Err(error) if *error.kind() == std::num::IntErrorKind::PosOverflow => Some(i64::MAX),
		Err(_) => None,
	}
}
