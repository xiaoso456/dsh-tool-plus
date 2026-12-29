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

use self::{
	display::Display,
	format::Program,
	input::Input,
	options::{Options, Request, VERSION},
};
use crate::host::{Host, Refusal};

const FAILED: i32 = 1;

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = match options::parse(name, args) {
		Ok(Request::Work(options)) => dump(&mut host, options),
		Ok(Request::Help) => host.stdout.print(options::help(name)).map(|()| 0),
		Ok(Request::Version) => host.stdout.print(format!("{name} {VERSION}\n")).map(|()| 0),
		Err(refusal) => Err(refusal),
	};
	host.conclude(result)
}

fn dump(host: &mut Host, options: Options) -> Result<i32, Refusal> {
	let colors = options.colors.wanted(host);
	let program = Program::compile(&options.formats, colors)?;
	let mut out = host.stdout_clone();
	let mut input = Input::new(host, options.files, options.skip, options.length);
	let mut display = Display::new(&program, options.all)?;
	loop {
		let read = input.read(display.room())?;
		let text = if read == 0 { display.finish(input.start()) } else { display.take(read, input.start()) };
		out.print(text)?;
		if read == 0 {
			return Ok(if input.failed() { FAILED } else { 0 });
		}
	}
}
