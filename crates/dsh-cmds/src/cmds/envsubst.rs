//! `envsubst`: the values of environment variables in place of `$NAME` and `${NAME}`,
//! as on Linux (GNU gettext 0.23.2, compared by its behavior).

use std::{
	collections::{HashMap, HashSet},
	env,
	io::{self, Read},
};

use crate::{
	getopt::{Item, Spec},
	host::{Host, Refusal, strerror},
};

const SPEC: Spec = Spec { short: "vhV", long: &[("variables", 'v'), ("help", 'h'), ("version", 'V')] };

const HELP: &str = "Usage: envsubst [OPTION] [SHELL-FORMAT]

Copies standard input to standard output and replaces $NAME and ${NAME} by the
values of environment variables; by nothing where there is no such variable.
With SHELL-FORMAT, only the variables that it mentions are replaced.

  -v, --variables   list the variables that SHELL-FORMAT mentions, and do no more
  -h, --help        show this help
  -V, --version     show the version
";

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = work(&mut host, args);
	host.conclude(result)
}

fn work(host: &mut Host, args: &[String]) -> Result<i32, Refusal> {
	let (mut lists, mut help, mut version, mut operands) = (false, false, false, Vec::new());
	for item in SPEC.parse(args).map_err(Refusal::usage)? {
		match item {
			Item::Option('v', _) => lists = true,
			Item::Option('h', _) => help = true,
			Item::Option(..) => version = true,
			Item::Operand(operand) => operands.push(operand),
		}
	}
	if version {
		host.stdout.print(format!("envsubst (dsh-cmds) {}\n", env!("CARGO_PKG_VERSION")))?;
	} else if help {
		host.stdout.print(HELP)?;
	} else if operands.len() > 1 {
		return Err("too many arguments".to_owned().into());
	} else if lists {
		let format = operands.first().ok_or_else(|| "missing arguments".to_owned())?;
		let names: Vec<u8> = names(format.as_bytes()).flat_map(|name| [name, b"\n"].concat()).collect();
		host.stdout.print(names)?;
	} else {
		let only = operands.first().map(|format| names(format.as_bytes()).collect());
		substitute(host, only)?;
	}
	Ok(0)
}

/// Copies what comes in as soon as it is there.
fn substitute(host: &mut Host, only: Option<HashSet<&[u8]>>) -> Result<(), Refusal> {
	let mut chunk = vec![0; 1 << 16];
	let mut text = Vec::new();
	let mut done = Vec::with_capacity(chunk.len());
	// Asking the system takes longer than all the rest.
	let mut values = HashMap::new();
	loop {
		let read = match host.stdin.read(&mut chunk) {
			Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
			read => read.map_err(|error| format!("error while reading \"standard input\": {}", strerror(&error)))?,
		};
		text.extend_from_slice(&chunk[..read]);
		// A name may go on in what is read next.
		let ready = if read == 0 { text.len() } else { unfinished(&text).unwrap_or(text.len()) };
		for piece in Pieces(&text[..ready]) {
			match piece {
				Piece::Reference { name, .. } if only.as_ref().is_none_or(|only| only.contains(name)) => {
					if !values.contains_key(name) {
						values.insert(name.to_vec(), value(name));
					}
					done.extend_from_slice(&values[name]);
				},
				Piece::Reference { whole, .. } => done.extend_from_slice(whole),
				Piece::Literal(literal) => done.extend_from_slice(literal),
			}
		}
		text.drain(..ready);
		host.stdout.print(&done)?;
		done.clear();
		if read == 0 {
			return Ok(());
		}
	}
}

/// Windows finds a variable whatever the case of its name.
fn value(name: &[u8]) -> Vec<u8> {
	let value = str::from_utf8(name).ok().and_then(env::var_os).unwrap_or_default();
	#[cfg(unix)]
	return std::os::unix::ffi::OsStringExt::into_vec(value);
	#[cfg(not(unix))]
	return value.to_string_lossy().into_owned().into_bytes();
}

fn names(format: &[u8]) -> impl Iterator<Item = &[u8]> {
	Pieces(format).filter_map(|piece| match piece {
		Piece::Reference { name, .. } => Some(name),
		Piece::Literal(_) => None,
	})
}

enum Piece<'a> {
	Literal(&'a [u8]),
	Reference { name: &'a [u8], whole: &'a [u8] },
}

/// What a text consists of.
struct Pieces<'a>(&'a [u8]);

impl<'a> Iterator for Pieces<'a> {
	type Item = Piece<'a>;

	fn next(&mut self) -> Option<Piece<'a>> {
		let text = self.0;
		if text.is_empty() {
			return None;
		}
		let (piece, length) = match reference(text) {
			Some((name, length)) => (Piece::Reference { name, whole: &text[..length] }, length),
			None => {
				let length = text[1..].iter().position(|&byte| byte == b'$').map_or(text.len(), |at| at + 1);
				(Piece::Literal(&text[..length]), length)
			},
		};
		self.0 = &text[length..];
		Some(piece)
	}
}

/// The name in the reference that a text starts with, and the length of all of it.
fn reference(text: &[u8]) -> Option<(&[u8], usize)> {
	let after = text.strip_prefix(b"$")?;
	if let Some(braced) = after.strip_prefix(b"{") {
		let name = &braced[..name_length(braced)];
		return (!name.is_empty() && braced.get(name.len()) == Some(&b'}')).then_some((name, name.len() + 3));
	}
	let name = &after[..name_length(after)];
	(!name.is_empty()).then_some((name, name.len() + 1))
}

/// How much of the start of a text is a name.
fn name_length(text: &[u8]) -> usize {
	if text.first().is_none_or(u8::is_ascii_digit) {
		return 0;
	}
	text.iter().position(|&byte| !byte.is_ascii_alphanumeric() && byte != b'_').unwrap_or(text.len())
}

/// Where a text ends within what may become a reference.
fn unfinished(text: &[u8]) -> Option<usize> {
	let at = text.iter().rposition(|&byte| byte == b'$')?;
	let after = &text[at + 1..];
	let name = after.strip_prefix(b"{").unwrap_or(after);
	(name_length(name) == name.len()).then_some(at)
}
