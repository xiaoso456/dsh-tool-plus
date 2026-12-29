//! `free`, with the options and output of the one on Linux (procps-ng 4.0.8, compared
//! by its behavior), also where there is no `/proc/meminfo`.

mod memory;
mod options;
mod table;
#[cfg(test)]
mod tests;

use std::thread;

use self::{
	memory::Memory,
	options::{Options, Request},
};
use crate::host::{Host, Refusal};

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = match options::parse(args) {
		Ok(Request::Show(options)) => show(&mut host, &options),
		Ok(Request::Help) => host.stdout.print(options::help()),
		Ok(Request::Version) => host.stdout.print(options::VERSION),
		Err(refusal) => {
			// The original shows all of its help instead of pointing to it. Of a name on
			// the command line it says nothing else.
			if !refusal.message.is_empty() {
				host.error(refusal.message);
			}
			if refusal.hint {
				let _ = host.stderr.print(options::help());
			}
			return 1;
		},
	};
	host.conclude(result.map(|()| 0))
}

fn show(host: &mut Host, options: &Options) -> Result<(), Refusal> {
	let mut left = options.count;
	loop {
		host.stdout.print(table::render(&Memory::now()?, options))?;
		left = left.map(|left| left - 1);
		if left == Some(0) {
			return Ok(());
		}
		if !options.line {
			host.stdout.print("\n")?;
		}
		thread::sleep(options.pause);
	}
}
