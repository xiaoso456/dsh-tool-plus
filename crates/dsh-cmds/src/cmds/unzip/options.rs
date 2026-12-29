//! What a command line of unzip or zipinfo asks for.

use super::{
	console::{Code, Console},
	help,
};
use crate::pattern::Style;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
	Unzip,
	Zipinfo,
}

/// What to do with every archive.
#[derive(Debug)]
pub enum Task {
	ShowComment,
	/// Give the archive the time of its latest entry.
	Stamp,
	List { long: bool },
	Report(Report),
	Extract(Extraction),
}

/// The listings of zipinfo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
	/// Only what was asked for besides.
	Nothing,
	Names,
	NamesAndTotals,
	Short,
	Medium,
	Long,
	Verbose,
}

#[derive(Debug)]
pub struct Report {
	pub format: Format,
	pub header: bool,
	pub totals: bool,
	pub comment: bool,
	pub decimal_time: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
	Disk,
	Output,
	/// Nowhere: the data is only checked.
	Test,
}

/// Which files get the line ends of this system.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Conversion {
	None,
	/// Those that the archive says are text.
	Marked,
	All,
}

/// What happens to files that are there already.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Existing {
	Ask,
	Keep,
	Replace,
}

#[derive(Debug)]
#[cfg_attr(windows, expect(dead_code, reason = "files have no such owner and permissions there"))]
pub struct Extraction {
	pub target: Target,
	pub conversion: Conversion,
	pub directory: Option<String>,
	pub existing: Existing,
	/// Skip files that are not newer than what is there.
	pub update: bool,
	/// Create no files.
	pub freshen: bool,
	pub backup: bool,
	/// Put all files into one directory.
	pub flat: bool,
	pub keep_versions: bool,
	/// Names may lead out of the directory.
	pub parents: bool,
	pub controls: bool,
	pub special_bits: bool,
	pub owners: bool,
	pub directory_times: bool,
	pub file_times: bool,
}

#[derive(Debug)]
pub struct Options {
	pub mode: Mode,
	pub task: Task,
	pub quiet: u32,
	pub archive: String,
	pub wanted: Vec<String>,
	pub unwanted: Vec<String>,
	/// No names were given, not even an empty list of those to leave out.
	pub everything: bool,
	pub style: Style,
	pub lowercase: u32,
	pub escape: bool,
	pub ignore_unicode: bool,
	pub charset: Option<String>,
	pub password: Option<String>,
}

#[derive(Debug)]
pub enum Request {
	Work(Box<Options>),
	Say(String),
}

/// The arguments in a variable: separated by blanks, unless they are in quotes.
fn split_environment(text: &str) -> Vec<String> {
	let mut args = Vec::new();
	let mut rest = text.trim_start();
	while !rest.is_empty() {
		let mut arg = String::new();
		let quoted = rest.strip_prefix('"');
		let mut chars = quoted.unwrap_or(rest).chars();
		while let Some(c) = chars.next() {
			match c {
				'"' if quoted.is_some() => break,
				'\\' if quoted.is_some() => arg.extend(chars.next()),
				c if quoted.is_none() && c.is_ascii_whitespace() => break,
				c => arg.push(c),
			}
		}
		args.push(arg);
		rest = chars.as_str().trim_start();
	}
	args
}

/// The variables for options, with the one that counts first.
pub const VARIABLES: [(Mode, [&str; 2]); 2] = [(Mode::Unzip, ["UNZIP", "UNZIPOPT"]), (Mode::Zipinfo, ["ZIPINFO", "ZIPINFOOPT"])];

/// `variable` looks into the environment. Says what is wrong on `console`.
pub fn read(
	mode: Mode,
	variable: impl Fn(&str) -> Option<String>,
	args: &[String],
	console: &mut Console,
) -> Result<Request, Code> {
	let names = VARIABLES.iter().filter(|(of, _)| *of == mode).flat_map(|(_, names)| names);
	let environment = names.filter_map(|name| variable(name)).find(|value| !value.trim_start().is_empty());
	let mut all = environment.as_deref().map(split_environment).unwrap_or_default();
	all.extend_from_slice(args);

	let mut reading = Reading { args: all.into_iter().peekable(), negative: 0, given: Given::default() };
	let faulty = match mode {
		Mode::Unzip => reading.unzip_options(console)?,
		Mode::Zipinfo => reading.zipinfo_options(console)?,
	};
	let Reading { args: operands, given, .. } = reading;
	match given.help {
		0 => {},
		1 => return Ok(Request::Say(help::UNZIP.to_owned())),
		_ => return Ok(Request::Say(help::more())),
	}
	let faulty = faulty || (mode == Mode::Unzip && given.is_contradictory(console));

	let mut operands = operands;
	let archive = match operands.next() {
		Some(archive) if !faulty => archive,
		none => {
			if none.is_none() && given.list >= 2 {
				let known = VARIABLES.iter().flat_map(|(_, names)| names).map(|name| (*name, variable(name)));
				return Ok(Request::Say(help::version(&known.collect::<Vec<_>>())));
			}
			let usage = if mode == Mode::Unzip { help::UNZIP } else { help::ZIPINFO };
			if faulty || (mode == Mode::Unzip && !args.is_empty()) {
				console.tell(usage);
				return Err(Code::Usage);
			}
			return Ok(Request::Say(usage.to_owned()));
		},
	};
	// Elsewhere it is a character like any other.
	let archive = if cfg!(windows) { archive.replace('\\', "/") } else { archive };
	let names = Names::read(operands, given.directory.is_some(), console)?;
	given.finish(mode, archive, names, console)
}

/// What follows the archive on the command line.
#[derive(Default)]
struct Names {
	wanted: Vec<String>,
	unwanted: Vec<String>,
	everything: bool,
	directory: Option<String>,
}

impl Names {
	fn read(mut args: impl Iterator<Item = String>, has_directory: bool, console: &mut Console) -> Result<Self, Code> {
		let mut names = Self { everything: true, ..Self::default() };
		let mut excluding = false;
		while let Some(arg) = args.next() {
			if !has_directory && names.directory.is_none() && arg.starts_with("-d") {
				let directory = if arg.len() > 2 { Some(arg[2..].to_owned()) } else { args.next() };
				names.directory = Some(directory.ok_or_else(|| missing_directory(console))?);
				continue;
			}
			names.everything = false;
			if excluding {
				names.unwanted.push(arg);
			} else if arg == "-x" {
				excluding = true;
			} else {
				names.wanted.push(arg);
			}
		}
		Ok(names)
	}
}

fn missing_directory(console: &mut Console) -> Code {
	console.tell("error:  must specify directory to which to extract with -d option\n");
	Code::Usage
}

/// The options as they were given.
#[derive(Default)]
struct Given {
	help: u32,
	convert: u32,
	backup: bool,
	to_output: bool,
	ignore_case: bool,
	directory: Option<String>,
	skip_times: u32,
	freshen: bool,
	update: bool,
	charset: Option<String>,
	flat: bool,
	special_bits: bool,
	/// 1 for `-l`, 2 for `-v`.
	list: u32,
	lowercase: u32,
	keep: bool,
	replace: u32,
	password: Option<String>,
	quiet: u32,
	test: bool,
	stamp: bool,
	unicode: u32,
	keep_versions: bool,
	stop_at_slash: bool,
	owners: u32,
	comment: u32,
	parents: u32,
	controls: u32,
	format: Option<Format>,
	header: Option<bool>,
	totals: Option<bool>,
	/// Accepted and without effect.
	ignored: bool,
}

struct Reading<I: Iterator<Item = String>> {
	args: std::iter::Peekable<I>,
	/// How many `-` came before a letter. They take an option back.
	negative: u32,
	given: Given,
}

impl<I: Iterator<Item = String>> Reading<I> {
	/// The letters of the next argument, unless the options are over.
	fn letters(&mut self) -> Option<String> {
		self.args.next_if(|arg| arg.starts_with('-')).map(|arg| arg[1..].to_owned())
	}

	fn switch(&mut self, choose: impl Fn(&mut Given) -> &mut bool) {
		*choose(&mut self.given) = std::mem::take(&mut self.negative) == 0;
	}

	fn count(&mut self, by: u32, choose: impl Fn(&mut Given) -> &mut u32) {
		let value = choose(&mut self.given);
		*value = match std::mem::take(&mut self.negative) {
			0 => value.saturating_add(by),
			negative => value.saturating_sub(negative.max(by)),
		};
	}

	/// The rest of the argument, or the next one if it is no option.
	fn value(&mut self, rest: &mut String) -> Option<String> {
		if rest.is_empty() { self.args.next_if(|arg| !arg.starts_with('-')) } else { Some(std::mem::take(rest)) }
	}

	fn charset(&mut self, letter: char, rest: &mut String, console: &mut Console) -> Result<(), Code> {
		if self.negative > 0 {
			console.tell("error:  encodings can't be negated\n");
			return Err(Code::Usage);
		}
		let charset = self.value(rest).filter(|name| !name.starts_with('-') && !name.is_empty());
		if charset.is_none() {
			console.tell(format!("error:  a valid character encoding should follow the -{letter} argument\n"));
			return Err(Code::Usage);
		}
		self.given.charset = charset;
		Ok(())
	}

	/// Tells whether there was an option that does not exist.
	fn unzip_options(&mut self, console: &mut Console) -> Result<bool, Code> {
		let mut faulty = false;
		while let Some(mut rest) = self.letters() {
			while !rest.is_empty() {
				let letter = rest.remove(0);
				match letter {
					'-' => self.negative += 1,
					'a' => self.count(1, |given| &mut given.convert),
					'b' if std::mem::take(&mut self.negative) == 0 => self.given.convert = 0,
					'b' | 'e' | 'x' => {},
					'B' => self.switch(|given| &mut given.backup),
					'c' => self.switch(|given| &mut given.to_output),
					'C' => self.switch(|given| &mut given.ignore_case),
					'd' => {
						if self.negative > 0 {
							return Err(missing_directory(console));
						}
						if self.given.directory.is_some() {
							console.tell("error:  -d option used more than once (only one exdir allowed)\n");
							return Err(Code::Usage);
						}
						let directory = self.value(&mut rest).ok_or_else(|| missing_directory(console))?;
						self.given.directory = Some(directory);
					},
					'D' => self.count(1, |given| &mut given.skip_times),
					'f' => {
						self.switch(|given| &mut given.freshen);
						self.given.update = self.given.freshen;
					},
					'F' | 'M' => self.switch(|given| &mut given.ignored),
					'h' if self.given.help == 0 => self.given.help = if rest.starts_with('h') { 2 } else { 1 },
					'h' => {},
					'I' | 'O' => self.charset(letter, &mut rest, console)?,
					'j' => self.switch(|given| &mut given.flat),
					'K' => self.switch(|given| &mut given.special_bits),
					'l' => self.count(1, |given| &mut given.list),
					'L' => self.count(1, |given| &mut given.lowercase),
					'n' => self.switch(|given| &mut given.keep),
					'o' => self.count(1, |given| &mut given.replace),
					'p' => {
						let negative = self.negative > 0;
						self.count(999, |given| &mut given.quiet);
						self.given.to_output = !negative;
					},
					'P' => {
						// Another one is not looked at.
						if self.negative > 0 || self.given.password.is_none() {
							let password = if self.negative > 0 { None } else { self.value(&mut rest) };
							if password.is_none() {
								console.tell("error:  must give decryption password with -P option\n");
								return Err(Code::Usage);
							}
							self.given.password = password;
						}
					},
					'q' => self.count(1, |given| &mut given.quiet),
					't' => self.switch(|given| &mut given.test),
					'T' => self.switch(|given| &mut given.stamp),
					'u' => self.switch(|given| &mut given.update),
					'U' => self.count(1, |given| &mut given.unicode),
					'v' if self.negative == 0 && self.given.list == 0 => self.given.list = 2,
					'v' => self.count(1, |given| &mut given.list),
					'V' => self.switch(|given| &mut given.keep_versions),
					'W' => self.switch(|given| &mut given.stop_at_slash),
					'X' => self.count(1, |given| &mut given.owners),
					'z' => self.count(1, |given| &mut given.comment),
					'Z' => {
						console.tell("error:  -Z must be first option for ZipInfo mode (check UNZIP variable?)\n");
						faulty = true;
					},
					':' => self.count(1, |given| &mut given.parents),
					'^' => self.count(1, |given| &mut given.controls),
					_ => faulty = true,
				}
			}
		}
		Ok(faulty)
	}

	/// Tells whether there was an option that does not exist.
	fn zipinfo_options(&mut self, console: &mut Console) -> Result<bool, Code> {
		let mut faulty = false;
		while let Some(mut rest) = self.letters() {
			while !rest.is_empty() {
				let letter = rest.remove(0);
				let format = match letter {
					'1' => Some(Format::Names),
					'2' => Some(Format::NamesAndTotals),
					's' => Some(Format::Short),
					'm' => Some(Format::Medium),
					'l' => Some(Format::Long),
					'v' => Some(Format::Verbose),
					_ => None,
				};
				if format.is_some() {
					// Taking one back leaves the default.
					self.given.format = format.filter(|_| std::mem::take(&mut self.negative) == 0);
					continue;
				}
				match letter {
					'-' => self.negative += 1,
					'C' => self.switch(|given| &mut given.ignore_case),
					'h' => self.given.header = Some(std::mem::take(&mut self.negative) == 0),
					't' => self.given.totals = Some(std::mem::take(&mut self.negative) == 0),
					'I' | 'O' => self.charset(letter, &mut rest, console)?,
					'M' => self.switch(|given| &mut given.ignored),
					'T' => self.switch(|given| &mut given.stamp),
					'U' => self.count(1, |given| &mut given.unicode),
					'W' => self.switch(|given| &mut given.stop_at_slash),
					'z' => self.given.comment = (std::mem::take(&mut self.negative) == 0).into(),
					'Z' => {},
					_ => faulty = true,
				}
			}
		}
		Ok(faulty)
	}
}

impl Given {
	fn is_contradictory(&self, console: &mut Console) -> bool {
		let contradictory =
			(self.to_output && (self.test || self.update)) || (self.test && self.update) || (self.freshen && self.keep);
		if contradictory {
			console.tell("error:  -fn or any combination of -c, -l, -p, -t, -u and -v options invalid\n");
		}
		if self.replace > 0 && self.keep {
			console.tell("caution:  both -n and -o specified; ignoring -o\n");
		}
		contradictory
	}

	fn finish(self, mode: Mode, archive: String, names: Names, console: &mut Console) -> Result<Request, Code> {
		let directory = self.directory.clone().or(names.directory);
		let task = match mode {
			Mode::Zipinfo => Task::Report(self.report(!names.everything)),
			_ if self.comment > 0 => Task::ShowComment,
			_ if self.stamp => Task::Stamp,
			_ if self.list > 0 && !self.test && !self.to_output => Task::List { long: self.list > 1 },
			_ => Task::Extract(self.extraction(directory.clone())),
		};
		let to_disk = matches!(&task, Task::Extract(Extraction { target: Target::Disk, .. }));
		if directory.is_some() && !to_disk {
			console.tell("caution:  not extracting; -d ignored\n");
		}
		Ok(Request::Work(Box::new(Options {
			mode,
			task,
			quiet: self.quiet,
			archive,
			wanted: names.wanted,
			unwanted: names.unwanted,
			everything: names.everything,
			style: Style { ignore_case: self.ignore_case, stop_at_slash: self.stop_at_slash, literal: false },
			lowercase: self.lowercase,
			escape: self.unicode == 1,
			ignore_unicode: self.unicode > 1,
			charset: self.charset,
			password: self.password,
		})))
	}

	fn extraction(&self, directory: Option<String>) -> Extraction {
		let target = match (self.test, self.to_output) {
			(true, _) => Target::Test,
			(_, true) => Target::Output,
			_ => Target::Disk,
		};
		Extraction {
			target,
			conversion: match self.convert {
				0 => Conversion::None,
				1 => Conversion::Marked,
				_ => Conversion::All,
			},
			directory,
			existing: match (self.keep, self.replace) {
				(true, _) => Existing::Keep,
				(_, 0) => Existing::Ask,
				_ => Existing::Replace,
			},
			update: self.update,
			freshen: self.freshen,
			backup: self.backup,
			flat: self.flat,
			keep_versions: self.keep_versions,
			parents: self.parents > 0,
			controls: self.controls > 0,
			special_bits: self.special_bits,
			owners: self.owners > 0,
			directory_times: self.skip_times == 0,
			file_times: self.skip_times < 2,
		}
	}

	/// `some` tells that names were given. Then only the listing is of interest.
	fn report(&self, some: bool) -> Report {
		let asked = self.header == Some(true) || self.totals == Some(true);
		let format = self.format.unwrap_or(if asked && !some { Format::Nothing } else { Format::Short });
		let (header, totals) = match format {
			Format::Names => (false, false),
			Format::Nothing | Format::NamesAndTotals => (self.header == Some(true), self.totals == Some(true)),
			Format::Verbose => (self.header != Some(false), self.totals == Some(true)),
			_ => (self.header.unwrap_or(!some), self.totals.unwrap_or(!some)),
		};
		let comment = self.comment > 0 && format != Format::Names;
		Report { format, header, totals, comment, decimal_time: self.stamp }
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn read_line(mode: Mode, environment: &'static str, line: &str) -> Result<Request, Code> {
		let args: Vec<_> = line.split_whitespace().map(str::to_owned).collect();
		let variable = |name: &str| ["UNZIPOPT", "ZIPINFO"].contains(&name).then(|| environment.to_owned());
		read(mode, variable, &args, &mut Console::new())
	}

	fn options(mode: Mode, environment: &'static str, line: &str) -> Options {
		match read_line(mode, environment, line) {
			Ok(Request::Work(options)) => *options,
			other => panic!("{line}: {other:?}"),
		}
	}

	#[test]
	fn names_and_directory_come_in_any_order() {
		for line in [
			"-d out a.zip b c -x d",
			"a.zip b c -dout -x d",
			"a.zip -d out b c -x d",
			"a.zip b c -x d -d out",
			"a.zip b -d out c -x d",
		] {
			let options = options(Mode::Unzip, "", line);
			assert_eq!((options.archive.as_str(), options.everything), ("a.zip", false), "{line}");
			assert_eq!((options.wanted.join(" "), options.unwanted.join(" ")), ("b c".into(), "d".into()), "{line}");
			assert!(matches!(options.task, Task::Extract(Extraction { directory: Some(name), .. }) if name == "out"), "{line}");
		}
		assert!(options(Mode::Unzip, "", "a.zip -d out").everything);
	}

	#[test]
	fn options_are_joined_and_taken_back() {
		let extraction = |environment, line| match options(Mode::Unzip, environment, line).task {
			Task::Extract(extraction) => extraction,
			other => panic!("{line}: {other:?}"),
		};
		assert_eq!(extraction("", "-qo a").existing, Existing::Replace);
		assert_eq!(extraction("", "-o --o a").existing, Existing::Ask);
		assert_eq!(extraction("-o", "a").existing, Existing::Replace);
		assert_eq!(extraction("-o", "--o a").existing, Existing::Ask);
		assert_eq!(extraction("", "-aaa a").conversion, Conversion::All);
		assert_eq!(extraction("", "-aa --a a").conversion, Conversion::Marked);
		assert_eq!(extraction("", "-p a").target, Target::Output);
		assert_eq!(options(Mode::Unzip, "", "-p a").quiet, 999);
		assert_eq!(options(Mode::Unzip, "", "-p --p a").quiet, 0);
		assert_eq!(extraction("\"-P\" \"a \\\"b\"", "a").target, Target::Disk);
		assert_eq!(options(Mode::Unzip, "-P \"a \\\"b\"", "a").password.as_deref(), Some("a \"b"));
	}

	#[test]
	fn the_last_word_on_what_to_do() {
		let task = |line| format!("{:?}", options(Mode::Unzip, "", line).task);
		assert!(task("-l a").starts_with("List { long: false"));
		assert!(task("-v a").starts_with("List { long: true"));
		assert!(task("-lv a").starts_with("List { long: true"));
		assert!(task("-lt a").contains("Test"));
		assert!(task("-z a").starts_with("ShowComment"));
		assert!(task("-T a").starts_with("Stamp"));
	}

	#[test]
	fn what_makes_no_sense_is_refused() {
		for line in ["-tu a", "-cu a", "-fn a", "-Y a", "-d", "-d -x a", "a -d", "-P", "-O", "-q", "-dx -dy a", "--O gbk a", "-lZ a"] {
			assert_eq!(read_line(Mode::Unzip, "", line).err(), Some(Code::Usage), "{line}");
		}
		for line in ["", "-h", "-hh", "-v"] {
			assert!(matches!(read_line(Mode::Unzip, "", line), Ok(Request::Say(_))), "{line}");
		}
	}

	#[test]
	fn listings_have_headers_unless_names_are_given() {
		let report = |line| match options(Mode::Zipinfo, "", line).task {
			Task::Report(Report { format, header, totals, .. }) => (format, header, totals),
			other => panic!("{line}: {other:?}"),
		};
		let cases = [
			("a", (Format::Short, true, true)),
			("a x", (Format::Short, false, false)),
			("-h a x", (Format::Short, true, false)),
			("-t a", (Format::Nothing, false, true)),
			("-t a x", (Format::Short, false, true)),
			("--h a", (Format::Short, false, true)),
			("-1ht a", (Format::Names, false, false)),
			("-2h a", (Format::NamesAndTotals, true, false)),
			("-v a", (Format::Verbose, true, false)),
			("-ml a", (Format::Long, true, true)),
			("-l --l a", (Format::Short, true, true)),
		];
		for (line, expected) in cases {
			assert_eq!(report(line), expected, "{line}");
		}
	}
}
