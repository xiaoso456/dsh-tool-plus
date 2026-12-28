//! The command line, and the formats that `-C` and the like stand for.

use std::fs;

use super::size::{self, Unusable};
use crate::{
	getopt::{Item, Spec},
	host::strerror,
};

const SPEC: Spec = Spec {
	short: "bXcCde:f:L::n:os:vxhV",
	long: &[
		("one-byte-octal", 'b'),
		("one-byte-hex", 'X'),
		("one-byte-char", 'c'),
		("canonical", 'C'),
		("two-bytes-decimal", 'd'),
		("two-bytes-octal", 'o'),
		("two-bytes-hex", 'x'),
		("format", 'e'),
		("format-file", 'f'),
		("color", 'L'),
		("length", 'n'),
		("skip", 's'),
		("no-squeezing", 'v'),
		("help", 'h'),
		("version", 'V'),
	],
};

pub const VERSION: &str = "from util-linux 2.42.4 (dsh-cmds)";

pub fn help(name: &str) -> String {
	format!(
		"
Usage:
 {name} [options] <file>...

Display file contents in hexadecimal, decimal, octal, or ascii.

Options:
 -b, --one-byte-octal      one-byte octal display
 -X, --one-byte-hex        one-byte hexadecimal display
 -c, --one-byte-char       one-byte character display
 -C, --canonical           canonical hex+ASCII display
 -d, --two-bytes-decimal   two-byte decimal display
 -o, --two-bytes-octal     two-byte octal display
 -x, --two-bytes-hex       two-byte hexadecimal display
 -L, --color[=<mode>]      interpret color formatting specifiers
                             colors are enabled by default
 -e, --format <format>     format string to be used for displaying data
 -f, --format-file <file>  file that contains format strings
 -n, --length <length>     interpret only length bytes of input
 -s, --skip <offset>       skip offset bytes from the beginning
 -v, --no-squeezing        output identical lines

 -h, --help                display this help
 -V, --version             display version

Arguments:
 Values for <length> and <offset> may be followed by a suffix: KiB, MiB,
 GiB, TiB, PiB, EiB, ZiB, or YiB (where the \"iB\" is optional).
"
	)
}

/// The last line, with the size.
const END: &str = r#""%07.7_Ax\n""#;
const PLAIN: &[&str] = &[END, r#""%07.7_ax " 8/2 "%04x " "\n""#];
const CANONICAL: &[&str] = &[
	r#""%08.8_Ax\n""#,
	r#""%08.8_ax  " 8/1 "%02x " "  " 8/1 "%02x " "#,
	r#""  |" 16/1 "%_p" "|\n""#,
];

/// The formats of an option that chooses a display.
fn preset(letter: char) -> Option<&'static [&'static str]> {
	Some(match letter {
		'b' => &[END, r#""%07.7_ax " 16/1 "%03o " "\n""#],
		'X' => &[END, r#""%07.7_ax " 16/1 " %02x " "\n""#],
		'c' => &[END, r#""%07.7_ax " 16/1 "%3_c " "\n""#],
		'C' => CANONICAL,
		'd' => &[END, r#""%07.7_ax " 8/2 "  %05u " "\n""#],
		'o' => &[END, r#""%07.7_ax " 8/2 " %06o " "\n""#],
		'x' => &[END, r#""%07.7_ax " 8/2 "   %04x " "\n""#],
		_ => return None,
	})
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum ColorMode {
	#[default]
	Unsaid,
	Auto,
	Never,
	Always,
}

#[derive(Default)]
pub struct Options {
	pub formats: Vec<Vec<u8>>,
	pub colors: ColorMode,
	pub length: Option<u64>,
	pub skip: u64,
	/// Lines like the one before are shown too.
	pub all: bool,
	pub files: Vec<String>,
}

pub enum Request {
	Work(Options),
	Help,
	Version,
}

pub struct Refusal {
	pub message: String,
	/// Whether to point to `--help`.
	pub hint: bool,
}

impl From<String> for Refusal {
	fn from(message: String) -> Self {
		Self { message, hint: false }
	}
}

pub fn parse(name: &str, args: &[String]) -> Result<Request, Refusal> {
	let mut options = Options::default();
	for item in SPEC.parse(args).map_err(|message| Refusal { message, hint: true })? {
		let (letter, value) = match item {
			Item::Option(letter, value) => (letter, value),
			Item::Operand(file) => {
				options.files.push(file);
				continue;
			},
		};
		let text = value.as_deref().unwrap_or_default();
		match letter {
			'e' => options.formats.push(text.into()),
			'f' => read_formats(text, &mut options.formats)?,
			'L' => options.colors = value.as_deref().map_or(Ok(ColorMode::Auto), color_mode)?,
			'n' => options.length = Some(number(text, "length")?),
			's' => options.skip = number(text, "offset")?,
			'v' => options.all = true,
			'h' => return Ok(Request::Help),
			'V' => return Ok(Request::Version),
			_ => add(preset(letter).unwrap_or_default(), &mut options.formats),
		}
	}
	if options.formats.is_empty() {
		add(if name == "hd" { CANONICAL } else { PLAIN }, &mut options.formats);
	}
	Ok(Request::Work(options))
}

fn add(preset: &[&str], formats: &mut Vec<Vec<u8>>) {
	formats.extend(preset.iter().map(|format| format.as_bytes().to_vec()));
}

/// One format on each line, except for empty ones and those that start with `#`.
fn read_formats(file: &str, formats: &mut Vec<Vec<u8>>) -> Result<(), String> {
	let text = fs::read(file).map_err(|error| format!("can't read {file}: {}", strerror(&error)))?;
	let lines = text.split(|&byte| byte == b'\n').map(<[u8]>::trim_ascii);
	formats.extend(lines.filter(|line| !line.is_empty() && !line.starts_with(b"#")).map(<[u8]>::to_vec));
	Ok(())
}

fn color_mode(text: &str) -> Result<ColorMode, String> {
	let name = text.strip_prefix('=').unwrap_or(text);
	match name.to_ascii_lowercase().as_str() {
		"auto" => Ok(ColorMode::Auto),
		"never" => Ok(ColorMode::Never),
		"always" => Ok(ColorMode::Always),
		_ => Err(format!("unsupported color mode: {name}")),
	}
}

fn number(text: &str, what: &str) -> Result<u64, String> {
	size::parse(text).map_err(|unusable| {
		let reason = match unusable {
			Unusable::Invalid => "Invalid argument",
			Unusable::TooLarge => "Numerical result out of range",
		};
		format!("failed to parse {what}: '{text}': {reason}")
	})
}
