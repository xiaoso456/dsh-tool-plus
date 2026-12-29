//! The command line, checked in the order in which the original does.

use super::uuid::{Uuid, hex};
use crate::{
	getopt::{Item, Spec, whole_number},
	host::Refusal,
};

const SPEC: Spec = Spec {
	short: "C:rtn:N:msx67hV",
	long: &[
		("random", 'r'),
		("time", 't'),
		("namespace", 'n'),
		("name", 'N'),
		("md5", 'm'),
		("count", 'C'),
		("sha1", 's'),
		("hex", 'x'),
		("time-v6", '6'),
		("time-v7", '7'),
		("help", 'h'),
		("version", 'V'),
	],
};

pub const VERSION: &str = "uuidgen from util-linux 2.42.4 (dsh-cmds)\n";
pub const HELP: &str = "
Usage:
 uuidgen [options]

Create UUIDs; without options, a random one.

Options:
 -r, --random          from random numbers (version 4)
 -t, --time            from the time (version 1)
 -6, --time-v6         from the time, in the order of creation (version 6)
 -7, --time-v7         from the time and random numbers (version 7)
 -m, --md5             from a namespace and a name, with MD5 (version 3)
 -s, --sha1            from a namespace and a name, with SHA-1 (version 5)
 -n, --namespace <ns>  the namespace: @dns, @url, @oid, @x500 or a UUID
 -N, --name <name>     the name
 -x, --hex             the name is given in hexadecimal
 -C, --count <num>     how many to create
 -h, --help            display this help
 -V, --version         display version
";

/// Options of which only one can be there. The first list that has two decides.
const EXCLUSIVE: &[&str] = &["67mrst", "Cms", "Nrt", "nrt"];

pub enum Kind {
	Random,
	Time,
	TimeV6,
	TimeV7,
	Md5 { namespace: Uuid, name: Vec<u8> },
	Sha1 { namespace: Uuid, name: Vec<u8> },
}

pub enum Request {
	Generate { kind: Kind, count: u32 },
	Help,
	Version,
}

pub fn parse(args: &[String]) -> Result<Request, Refusal> {
	let mut kind = 'r';
	let (mut count, mut is_hex, mut namespace, mut name) = (1, false, None, None);
	let mut seen = String::new();
	for item in SPEC.each(args) {
		let (letter, value) = match item.map_err(Refusal::usage)? {
			Item::Option(letter, value) => (letter, value),
			Item::Operand(_) => continue,
		};
		if let Some(other) = excluded(&seen, letter) {
			return Err(format!("options --{} and --{} cannot be combined", long(other), long(letter)).into());
		}
		seen.push(letter);
		match letter {
			'C' => count = number(&value.unwrap_or_default())?,
			'n' => namespace = value,
			'N' => name = value,
			'x' => is_hex = true,
			'h' => return Ok(Request::Help),
			'V' => return Ok(Request::Version),
			_ => kind = letter,
		}
	}
	let hashes = matches!(kind, 'm' | 's');
	let (namespace, name) = match (namespace, name) {
		(Some(_), None) => return Err(Refusal::usage("--namespace requires --name argument")),
		(None, Some(_)) => return Err(Refusal::usage("--name requires --namespace argument")),
		(Some(_), Some(_)) if !hashes => return Err(Refusal::usage("--namespace requires --md5 or --sha1")),
		(None, None) if hashes => return Err(Refusal::usage("--md5 or --sha1 requires --namespace argument")),
		(None, None) => {
			let kind = match kind {
				't' => Kind::Time,
				'6' => Kind::TimeV6,
				'7' => Kind::TimeV7,
				_ => Kind::Random,
			};
			return Ok(Request::Generate { kind, count });
		},
		(Some(namespace), Some(name)) => (namespace, name),
	};
	let name = if is_hex { hex(name.as_bytes()).ok_or_else(|| Refusal::usage("not a valid hex string"))? } else { name.into_bytes() };
	let namespace = known_or_given(&namespace)?;
	let kind = if kind == 'm' { Kind::Md5 { namespace, name } } else { Kind::Sha1 { namespace, name } };
	Ok(Request::Generate { kind, count })
}

/// What was there before that `letter` does not go with.
fn excluded(seen: &str, letter: char) -> Option<char> {
	let lists = EXCLUSIVE.iter().filter(|list| list.contains(letter));
	lists.flat_map(|list| seen.chars().find(|&other| other != letter && list.contains(other))).next()
}

fn long(letter: char) -> &'static str {
	SPEC.long.iter().find(|option| option.1 == letter).map_or("", |option| option.0)
}

fn known_or_given(namespace: &str) -> Result<Uuid, Refusal> {
	match namespace {
		"@dns" => Ok(Uuid::DNS),
		"@url" => Ok(Uuid::URL),
		"@oid" => Ok(Uuid::OID),
		"@x500" => Ok(Uuid::X500),
		_ if namespace.len() > 1 && namespace.starts_with('@') => Err(Refusal::usage(format!("unknown namespace alias: '{namespace}'"))),
		_ => Uuid::parse(namespace).ok_or_else(|| Refusal::usage(format!("invalid uuid for namespace: '{namespace}'"))),
	}
}

fn number(text: &str) -> Result<u32, Refusal> {
	let number = whole_number(text).ok_or_else(|| format!("invalid count: '{text}'"))?;
	u32::try_from(number).map_err(|_| format!("invalid count: '{text}': Numerical result out of range").into())
}
