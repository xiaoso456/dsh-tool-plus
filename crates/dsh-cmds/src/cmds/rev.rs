//! `rev`: the characters of each line in reverse order, as on Linux (util-linux
//! 2.42.4, whose source is under the BSD license).
//!
//! Text is always taken to be UTF-8, whatever the locale says.

use std::{
	fs::File,
	io::{self, BufRead, BufReader, Read},
	path::Path,
};

use crate::{
	getopt::{Item, Spec},
	host::{Host, OutputStream, Refusal, strerror},
};

const SPEC: Spec = Spec { short: "0hV", long: &[("zero", '0'), ("help", 'h'), ("version", 'V')] };

const VERSION: &str = "rev from util-linux 2.42.4 (dsh-cmds)\n";
const HELP: &str = "
Usage:
 rev [options] [<file> ...]

Reverse lines characterwise.

Options:
 -0, --zero     use the NUL byte as line separator
 -h, --help     display this help
 -V, --version  display version
";

/// How much is read, and at most collected before it is written.
const CHUNK: usize = 1 << 16;

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = reverse(&mut host, args);
	host.conclude(result)
}

fn reverse(host: &mut Host, args: &[String]) -> Result<i32, Refusal> {
	let mut separator = b'\n';
	let mut files = Vec::new();
	for item in SPEC.each(args) {
		match item.map_err(Refusal::usage)? {
			Item::Option('0', _) => separator = 0,
			Item::Option('h', _) => return host.stdout.print(HELP).map(|()| 0),
			Item::Option(..) => return host.stdout.print(VERSION).map(|()| 0),
			Item::Operand(file) => files.push(file),
		}
	}
	let mut out = host.stdout_clone();
	if files.is_empty() {
		reverse_lines(&mut host.stdin, separator, &mut out)?;
	}
	let mut status = 0;
	for name in files {
		match File::open(&name) {
			Ok(file) => reverse_lines(file, separator, &mut out)?,
			// Linux can open a directory, only not read it.
			Err(_) if Path::new(&name).is_dir() => return Err(unreadable(&io::ErrorKind::IsADirectory.into())),
			Err(error) => {
				host.error(format!("cannot open {name}: {}", strerror(&error)));
				status = 1;
			},
		}
	}
	Ok(status)
}

fn unreadable(error: &io::Error) -> Refusal {
	format!("fgetwc() failed: {}", strerror(error)).into()
}

fn reverse_lines(source: impl Read, separator: u8, out: &mut OutputStream) -> Result<(), Refusal> {
	let mut source = BufReader::with_capacity(CHUNK, source);
	let mut line = Vec::new();
	let mut done = Vec::with_capacity(CHUNK);
	loop {
		line.clear();
		let outcome = match source.read_until(separator, &mut line) {
			Ok(0) => return out.print(done),
			Ok(_) => reverse_line(&line, separator, &mut done),
			Err(error) => Err(unreadable(&error)),
		};
		// Nothing is held back while the next line has to be waited for.
		if outcome.is_err() || done.len() >= CHUNK || source.buffer().is_empty() {
			out.print(&done)?;
			done.clear();
		}
		outcome?;
	}
}

/// The separator stays at the end.
fn reverse_line(line: &[u8], separator: u8, done: &mut Vec<u8>) -> Result<(), Refusal> {
	let (text, end) = match line.strip_suffix(&[separator]) {
		Some(text) => (text, &line[text.len()..]),
		None => (line, &[][..]),
	};
	if text.is_ascii() {
		done.extend(text.iter().rev());
	} else {
		let text = str::from_utf8(text).map_err(|_| "fgetwc() failed: Invalid or incomplete multibyte or wide character".to_owned())?;
		let mut bytes = [0; 4];
		for character in text.chars().rev() {
			done.extend_from_slice(character.encode_utf8(&mut bytes).as_bytes());
		}
	}
	done.extend_from_slice(end);
	Ok(())
}
