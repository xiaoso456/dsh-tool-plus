//! The command line.

use std::time::Duration;

use crate::{
	getopt::{Item, Spec, whole_number},
	host::Refusal,
};

const SPEC: Spec = Spec {
	short: "bkmghlLtvc:s:wV",
	long: &[
		("bytes", 'b'),
		("kilo", 'K'),
		("mega", 'M'),
		("giga", 'G'),
		("tera", 'T'),
		("peta", 'P'),
		("kibi", 'k'),
		("mebi", 'm'),
		("gibi", 'g'),
		("tebi", 'i'),
		("pebi", 'e'),
		("human", 'h'),
		("si", 'S'),
		("lohi", 'l'),
		("line", 'L'),
		("total", 't'),
		("committed", 'v'),
		("seconds", 's'),
		("count", 'c'),
		("wide", 'w'),
		("help", '?'),
		("version", 'V'),
	],
};

pub const VERSION: &str = "free from procps-ng 4.0.8 (dsh-cmds)\n";

pub fn help() -> &'static str {
	"
Usage:
 free [options]

Shows how much memory and swap space there is, is used and is free.

Unit, KiB if there is none:
 -b, --bytes                          bytes
 -k, --kibi, -m, --mebi, -g, --gibi   KiB, MiB, GiB
     --tebi, --pebi                   TiB, PiB
     --kilo, --mega, --giga, --tera, --peta
                                      kB, MB, GB, TB, PB
     --si                             steps of 1000 instead of 1024
 -h, --human                          for each number the unit that suits it

Rows and columns:
 -w, --wide         buffers and cache in columns of their own
 -l, --lohi         add low and high memory
 -t, --total        add the sum of memory and swap space
 -v, --committed    add the memory that was promised, and the limit for it
 -L, --line         only four numbers, on one line

Repetition:
 -s, --seconds <n>  again every <n> seconds, which can be a fraction
 -c, --count <n>    <n> times, every second if there is no -s

     --help         display this help
 -V, --version      display version
"
}

#[derive(Default)]
pub struct Options {
	pub scale: Scale,
	pub wide: bool,
	pub lohi: bool,
	pub total: bool,
	pub committed: bool,
	pub line: bool,
	pub pause: Duration,
	/// Without an end if there is none.
	pub count: Option<i64>,
}

#[derive(Clone, Copy, Default)]
pub struct Scale {
	/// Steps of 1000 instead of 1024.
	pub si: bool,
	/// Steps from bytes to the unit, unless each number gets the one that suits it.
	pub steps: Option<u32>,
}

pub enum Request {
	Show(Options),
	Help,
	Version,
}

pub fn parse(args: &[String]) -> Result<Request, Refusal> {
	let mut options = Options::default();
	let mut unit = None;
	let (mut human, mut extra) = (false, false);
	let mut pause = None;
	for item in SPEC.each(args) {
		let (letter, value) = match item.map_err(Refusal::usage)? {
			Item::Option(letter, value) => (letter, value.unwrap_or_default()),
			Item::Operand(_) => {
				extra = true;
				continue;
			},
		};
		match letter {
			'h' => human = true,
			'S' => options.scale.si = true,
			'l' => options.lohi = true,
			'L' => options.line = true,
			't' => options.total = true,
			'v' => options.committed = true,
			'w' => options.wide = true,
			's' => pause = Some(seconds(&value)?),
			'c' => options.count = Some(count(&value)?),
			'?' => return Ok(Request::Help),
			'V' => return Ok(Request::Version),
			_ if unit.is_some() => return Err("Multiple unit options don't make sense.".to_owned().into()),
			_ => unit = Some(letter),
		}
	}
	if extra {
		return Err(Refusal::usage(""));
	}
	let unit = unit.unwrap_or('k');
	options.scale.si |= unit.is_ascii_uppercase();
	options.scale.steps = (!human).then_some(match unit {
		'b' => 0,
		'k' | 'K' => 1,
		'm' | 'M' => 2,
		'g' | 'G' => 3,
		'i' | 'T' => 4,
		_ => 5,
	});
	if pause.is_none() {
		options.count = options.count.or(Some(1));
	}
	options.pause = pause.unwrap_or(Duration::from_secs(1));
	Ok(Request::Show(options))
}

fn count(text: &str) -> Result<i64, Refusal> {
	let count = whole_number(text).ok_or_else(|| format!("failed to parse count argument: '{text}'"))?;
	if !(1..i64::MAX).contains(&count) {
		return Err(format!("failed to parse count argument: '{text}': Numerical result out of range").into());
	}
	Ok(count)
}

/// Digits, with a dot or a comma before the fraction.
fn seconds(text: &str) -> Result<Duration, Refusal> {
	let invalid = |reason: &str| Refusal::from(format!("seconds argument failed: '{text}'{reason}"));
	let number = text.trim_start();
	let (negative, number) = number.strip_prefix('-').map_or((false, number.strip_prefix('+').unwrap_or(number)), |rest| (true, rest));
	let whole = number.len() - number.trim_start_matches(|digit: char| digit.is_ascii_digit()).len();
	let (whole, rest) = number.split_at(whole);
	let fraction = rest.strip_prefix(['.', ',']);
	if text.is_empty() || fraction.is_some_and(|digits| !digits.bytes().all(|byte| byte.is_ascii_digit())) {
		return Err(invalid(""));
	}
	if fraction.is_none() && (whole.is_empty() || !rest.is_empty()) {
		return Err(invalid(": Invalid argument"));
	}
	let seconds: f64 = format!("0{whole}.{}0", fraction.unwrap_or_default()).parse().unwrap_or(f64::MAX);
	if negative || seconds < 1e-6 {
		return Err(format!("seconds argument `{text}' is not positive number").into());
	}
	Ok(Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX))
}
