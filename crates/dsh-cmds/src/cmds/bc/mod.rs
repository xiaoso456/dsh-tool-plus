//! `bc`, with the language and the output of GNU bc on Linux. The functions of
//! `-l` are those of the `bc` by Gavin Howard, which give the same digits.

mod arrays;
mod compiler;
mod input;
mod lexer;
mod machine;
mod number;
mod options;
mod output;
mod program;

use std::{
	fs,
	io::{self, Cursor, Write},
};

use self::{
	compiler::{Compiler, Dialect, Unit},
	input::{Source, Stdin},
	lexer::Lexer,
	machine::{Machine, Outcome},
	options::{HELP, LICENSE, Options, Request, VERSION},
	output::Output,
	program::Names,
};
use crate::host::{Host, strerror};

const FAILED: i32 = 1;

/// The functions of `-l`, unchanged from the `gen/lib.bc` of bc 7.1.0.
const MATH_LIBRARY: &str = include_str!("lib.bc");
const MATH_BASE: u32 = 10;
/// The scale that `-l` starts with.
const MATH_SCALE: u32 = 20;

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let standard = host.var("POSIXLY_CORRECT").is_some();
	let text = match options::parse(host.var("BC_ENV_ARGS"), standard, args) {
		Ok(Request::Work(options)) => match calculate(&mut host, &options) {
			Ok(code) => return code,
			Err(error) => return fail(&mut host, &error),
		},
		Ok(Request::Help) => HELP,
		Ok(Request::Version) => VERSION,
		Err(message) => {
			host.error(message, FAILED);
			let _ = host.stderr.write_all(HELP.as_bytes());
			return FAILED;
		},
	};
	match host.stdout.write_all(text.as_bytes()).and_then(|()| host.stdout.flush()) {
		Ok(()) => 0,
		Err(error) => fail(&mut host, &error),
	}
}

fn fail(host: &mut Host, error: &io::Error) -> i32 {
	host.error(format!("stdout: {}", strerror(error)), FAILED);
	FAILED
}

/// The files, and then standard input, are one program.
fn calculate(host: &mut Host, options: &Options) -> io::Result<i32> {
	let interactive = options.interactive || (host.stdin_is_terminal() && host.stdout.is_terminal());
	if interactive && !options.quiet {
		write!(host.stdout, "{VERSION}{LICENSE}")?;
	}
	let stdin = Stdin::new(std::mem::replace(&mut host.stdin, Box::new(io::empty())));
	let cuts_text = options.dialect != Dialect::Standard;
	let output = Output::new(host.stdout_clone(), host.var("BC_LINE_LENGTH"), cuts_text);
	let machine = Machine::new(options.dialect, stdin.clone(), output, host.stderr_clone());
	let mut session = Session { names: Names::default(), machine, options };
	if options.math {
		session.load_math_library();
	}
	for file in &options.files {
		let Ok(text) = fs::read(host.resolve(file)) else {
			session.machine.complain(&format!("File {file} is unavailable."))?;
			return Ok(FAILED);
		};
		if session.run(file, Source::File(Cursor::new(text)))? == Next::Leave {
			return Ok(0);
		}
	}
	session.run("(standard_in)", Source::Stdin(stdin))?;
	Ok(0)
}

#[derive(PartialEq, Eq)]
enum Next {
	GoOn,
	Leave,
}

struct Session<'a> {
	names: Names,
	machine: Machine,
	options: &'a Options,
}

impl Session<'_> {
	fn load_math_library(&mut self) {
		let mut lexer = Lexer::new(Source::File(Cursor::new(MATH_LIBRARY.into())));
		loop {
			match Compiler::new(&mut lexer, &mut self.names, &|_| false, Dialect::Extended).compile().0 {
				Unit::Definition(mut function) => {
					function.constant_base = Some(MATH_BASE);
					self.machine.define(function, &self.names);
				},
				Unit::End => break,
				_ => {},
			}
		}
		self.machine.set_scale(MATH_SCALE);
	}

	fn run(&mut self, name: &str, source: Source) -> io::Result<Next> {
		let mut lexer = Lexer::new(source);
		let next = loop {
			if lexer.may_wait() {
				self.machine.flush()?;
			}
			let is_void = |name| self.machine.is_void(name);
			let (unit, messages) = Compiler::new(&mut lexer, &mut self.names, &is_void, self.options.dialect).compile();
			for message in messages {
				self.machine.complain(&format!("{name} {}: {}", message.line, message.text))?;
			}
			match unit {
				Unit::Nothing => {},
				Unit::Definition(function) => self.machine.define(function, &self.names),
				Unit::Statements(code) => match self.machine.run(code, &self.names) {
					Outcome::Done => {},
					Outcome::Halted => break Next::Leave,
					Outcome::Broken(error) => return Err(error),
				},
				Unit::Quit => break Next::Leave,
				Unit::End => break Next::GoOn,
			}
		};
		self.machine.flush()?;
		Ok(next)
	}
}
