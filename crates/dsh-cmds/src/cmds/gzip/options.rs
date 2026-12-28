//! The options of `gzip`, `gunzip` and `zcat`.

use crate::getopt::{Item, Spec};

const PRESUME_INPUT_TTY: char = '\u{1}';
const RSYNCABLE: char = '\u{2}';
const SYNCHRONOUS: char = '\u{3}';

const SPEC: Spec = Spec {
	short: "ab:cdfhklLnNqrS:tvV123456789\u{1}\u{2}\u{3}",
	long: &[
		("ascii", 'a'),
		("to-stdout", 'c'),
		("stdout", 'c'),
		("decompress", 'd'),
		("uncompress", 'd'),
		("force", 'f'),
		("help", 'h'),
		("keep", 'k'),
		("list", 'l'),
		("license", 'L'),
		("no-name", 'n'),
		("name", 'N'),
		// Three dashes on the command line: for tests, that cannot offer a terminal.
		("-presume-input-tty", PRESUME_INPUT_TTY),
		("quiet", 'q'),
		("silent", 'q'),
		("recursive", 'r'),
		("rsyncable", RSYNCABLE),
		("suffix", 'S'),
		("synchronous", SYNCHRONOUS),
		("test", 't'),
		("verbose", 'v'),
		("version", 'V'),
		("fast", '1'),
		("best", '9'),
		("bits", 'b'),
	],
};

pub const HELP: &str = "\
Usage: gzip [OPTION]... [FILE]...
Compress FILEs, or decompress them with -d, and replace each by the result.
Without FILE, or when FILE is -, read standard input and write standard output.

  -a, --ascii        accepted; text and binary data are the same on this system
  -c, --stdout       write to standard output, keep the input files
  -d, --decompress   decompress (what gunzip does; zcat is -dc)
  -f, --force        overwrite output files, follow links, accept a terminal;
                     with -dc copy input that is not compressed as it is
  -h, --help         show this help
  -k, --keep         keep the input files
  -l, --list         list sizes, ratio and name of the contents
  -L, --license      show the license
  -n, --no-name      do not store or restore the original name and time
  -N, --name         store or restore the original name and time
  -q, --quiet        no warnings
  -r, --recursive    go through directories
      --rsyncable    let small changes of the input change little of the output
  -S, --suffix=SUF   use SUF instead of .gz
      --synchronous  have the output on the disk before the input is removed
  -t, --test         check the contents, write nothing
  -v, --verbose      show the name and ratio of each file
  -V, --version      show the version
  -1, --fast         compress faster
  -9, --best         compress better; the levels between are there too

Decompresses what gzip, compress, pack, compress -H and zip (first entry) wrote.
";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
	Compress,
	Decompress,
	List,
	Test,
}

pub struct Options {
	pub mode: Mode,
	/// Asks for other line ends, which there are none of.
	pub ascii: bool,
	pub to_stdout: bool,
	pub force: bool,
	pub keep: bool,
	/// Whether to store or restore name and time; `None` leaves it to the mode.
	pub with_name: Option<bool>,
	pub quiet: bool,
	pub verbose: bool,
	pub recursive: bool,
	pub rsyncable: bool,
	pub synchronous: bool,
	pub presume_input_tty: bool,
	/// What `-S` gave.
	pub suffix: Option<String>,
	pub level: u32,
	pub operands: Vec<String>,
}

pub enum Request {
	Work(Options),
	Help,
	License,
	Version,
}

/// The variable may set how to compress, and nothing that would change what a
/// script does with its files.
fn from_environment(variable: &str) -> Vec<String> {
	let allowed = |word: &str| {
		matches!(word, "--fast" | "--best" | "--rsyncable" | "--synchronous")
			|| word.strip_prefix('-').is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| (b'1'..=b'9').contains(&b)))
	};
	variable.split_whitespace().filter(|word| allowed(word)).map(str::to_owned).collect()
}

pub fn parse(name: &str, variable: Option<&str>, args: &[String]) -> Result<Request, String> {
	let mut options = Options {
		mode: if name == "gzip" { Mode::Compress } else { Mode::Decompress },
		ascii: false,
		to_stdout: name == "zcat",
		force: false,
		keep: false,
		with_name: None,
		quiet: false,
		verbose: false,
		recursive: false,
		rsyncable: false,
		synchronous: false,
		presume_input_tty: false,
		suffix: None,
		level: 6,
		operands: Vec::new(),
	};
	let mut words = from_environment(variable.unwrap_or_default());
	words.extend_from_slice(args);
	for item in SPEC.parse(&words)? {
		let (letter, value) = match item {
			Item::Operand(operand) => {
				options.operands.push(operand);
				continue;
			},
			Item::Option(letter, value) => (letter, value),
		};
		match letter {
			'a' => options.ascii = true,
			// It set the code length of an older format.
			'b' => {},
			'c' => options.to_stdout = true,
			'd' => options.mode = Mode::Decompress,
			'f' => options.force = true,
			'h' => return Ok(Request::Help),
			'k' => options.keep = true,
			'l' => options.mode = Mode::List,
			'L' => return Ok(Request::License),
			'n' => options.with_name = Some(false),
			'N' => options.with_name = Some(true),
			'q' => (options.quiet, options.verbose) = (true, false),
			'r' => options.recursive = true,
			'S' => options.suffix = value,
			't' => options.mode = Mode::Test,
			'v' => (options.verbose, options.quiet) = (true, false),
			'V' => return Ok(Request::Version),
			PRESUME_INPUT_TTY => options.presume_input_tty = true,
			RSYNCABLE => options.rsyncable = true,
			SYNCHRONOUS => options.synchronous = true,
			digit => options.level = digit.to_digit(10).unwrap_or(options.level),
		}
	}
	match options.suffix.as_deref() {
		Some("") => Err("invalid suffix ''".into()),
		Some(suffix) if suffix.contains('/') => Err("suffix contains '/'".into()),
		_ => Ok(Request::Work(options)),
	}
}
