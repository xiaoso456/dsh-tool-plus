//! `hexdump` and `hd`, with the options, formats and output of the ones on Linux
//! (util-linux 2.42.4, whose sources are under the BSD license).
//!
//! Everything is shown by format strings, `-C` and the like too:
//! `options` collects them, `format` compiles them, `display` applies them to the
//! blocks that come from `input`.

mod color;
mod display;
mod format;
mod input;
mod options;
mod printf;
mod size;

use std::io::Write;

use self::{
	display::Display,
	format::Program,
	input::Input,
	options::{Options, Request, VERSION},
};
use crate::host::{Host, strerror};

const FAILED: i32 = 1;

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = match options::parse(name, args) {
		Ok(Request::Work(options)) => dump(&mut host, options),
		Ok(Request::Help) => print(&mut host, &options::help(name)),
		Ok(Request::Version) => print(&mut host, &format!("{name} {VERSION}\n")),
		Err(refusal) => {
			host.error(refusal.message, FAILED);
			if refusal.hint {
				let _ = writeln!(host.stderr, "Try '{name} --help' for more information.");
			}
			return FAILED;
		},
	};
	result.unwrap_or_else(|message| {
		host.error(message, FAILED);
		FAILED
	})
}

fn write_error(error: std::io::Error) -> String {
	format!("write error: {}", strerror(&error))
}

fn print(host: &mut Host, text: &str) -> Result<i32, String> {
	host.stdout.write_all(text.as_bytes()).and_then(|()| host.stdout.flush()).map_err(write_error)?;
	Ok(0)
}

fn dump(host: &mut Host, options: Options) -> Result<i32, String> {
	let colors = options.colors.wanted(host);
	let program = Program::compile(&options.formats, colors)?;
	let mut out = host.stdout_clone();
	let mut input = Input::new(host, options.files, options.skip, options.length);
	let mut display = Display::new(&program, options.all)?;
	loop {
		let read = input.read(display.room())?;
		let text = if read == 0 { display.finish(input.start()) } else { display.take(read, input.start()) };
		out.write_all(text).and_then(|()| out.flush()).map_err(write_error)?;
		if read == 0 {
			return Ok(if input.failed() { FAILED } else { 0 });
		}
	}
}
