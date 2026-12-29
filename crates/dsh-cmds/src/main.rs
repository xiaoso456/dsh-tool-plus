//! Standalone busybox-style multi-call CLI for `@xiaoso/dsh-tool-plus`.
//!
//! Supports both explicit subcommand invocation (`dsh-cmds <cmd> [args...]`)
//! and symlink/hardlink `argv[0]` dispatch (`<cmd> [args...]`).

#![cfg_attr(all(unix, not(test)), no_main)]

mod cmds;
mod files;
mod getopt;
mod host;
mod moment;
mod native;
mod pattern;

use std::{env, path::Path};

fn argv0_stem(arg0: &str) -> Option<&str> {
	let stem = Path::new(arg0).file_stem()?.to_str()?;
	Some(stem)
}

/// The entry of a C program. That of Rust would ignore SIGPIPE, but a command has
/// to keep what it was started with: usually to end when its reader has gone.
#[cfg(all(unix, not(test)))]
#[unsafe(no_mangle)]
extern "C" fn main() -> std::ffi::c_int {
	std::process::exit(run())
}

#[cfg(any(not(unix), test))]
fn main() {
	std::process::exit(run())
}

fn run() -> i32 {
	let raw: Vec<String> = env::args_os().map(|arg| arg.to_string_lossy().into_owned()).collect();
	if let Some(arg0) = raw.first()
		&& let Some(stem) = argv0_stem(arg0)
		&& let Some(code) = cmds::run(stem, &raw[1..])
	{
		return code;
	}

	let Some(subcmd) = raw.get(1).map(String::as_str) else {
		eprintln!("usage: dsh-cmds <command> [args...]");
		eprintln!("commands: {}", cmds::COMMAND_NAMES.join(", "));
		return 2;
	};

	match subcmd {
		"--list" => {
			for name in cmds::COMMAND_NAMES {
				println!("{name}");
			}
			0
		},
		"--version" | "-V" => {
			println!("dsh-cmds {}", env!("CARGO_PKG_VERSION"));
			0
		},
		"--help" | "-h" => {
			println!("dsh-cmds {} — standalone shell utilities for @xiaoso/dsh-tool-plus", env!("CARGO_PKG_VERSION"));
			println!("usage: dsh-cmds <command> [args...]");
			println!("commands: {}", cmds::COMMAND_NAMES.join(", "));
			0
		},
		other => match cmds::run(other, &raw[2..]) {
			Some(code) => code,
			None => {
				eprintln!("dsh-cmds: unknown command '{other}'");
				127
			},
		},
	}
}
