//! The command line of `bc`, and what it says about itself.

use super::compiler::Dialect;
use crate::getopt::{Item, Spec};

const SPEC: Spec = Spec {
	short: "hilqswvV",
	long: &[
		("help", 'h'),
		("interactive", 'i'),
		("mathlib", 'l'),
		("quiet", 'q'),
		("standard", 's'),
		("version", 'v'),
		("warn", 'w'),
	],
};

pub const HELP: &str = "\
usage: bc [options] [file ...]
  -h  --help         print this usage and exit
  -i  --interactive  force interactive mode
  -l  --mathlib      use the predefined math routines
  -q  --quiet        don't print initial banner
  -s  --standard     non-standard bc constructs are errors
  -w  --warn         warn about non-standard bc constructs
  -v  --version      print version information and exit
";

pub const VERSION: &str = "bc 1.07.1 (dsh-cmds)\n";

pub const LICENSE: &str = "\
bc of dsh-cmds, MIT License.
The software is provided \"as is\", without warranty of any kind.
";

#[derive(Default)]
pub struct Options {
	pub dialect: Dialect,
	pub interactive: bool,
	pub math: bool,
	pub quiet: bool,
	pub files: Vec<String>,
}

pub enum Request {
	Work(Options),
	Help,
	Version,
}

/// `preset` is what `BC_ENV_ARGS` holds, `standard` whether `POSIXLY_CORRECT` is set.
pub fn parse(preset: Option<&str>, standard: bool, args: &[String]) -> Result<Request, String> {
	let mut options = Options::default();
	if standard {
		options.dialect = Dialect::Standard;
	}
	let preset: Vec<String> = preset.unwrap_or_default().split_whitespace().map(str::to_owned).collect();
	for args in [&preset, args] {
		for item in SPEC.parse(args)? {
			match item {
				Item::Operand(file) => options.files.push(file),
				Item::Option(letter, _) => match letter {
					'h' => return Ok(Request::Help),
					'v' | 'V' => return Ok(Request::Version),
					'i' => options.interactive = true,
					'l' => options.math = true,
					'q' => options.quiet = true,
					's' => options.dialect = Dialect::Standard,
					_ => options.dialect = Dialect::Warn,
				},
			}
		}
	}
	Ok(Request::Work(options))
}
