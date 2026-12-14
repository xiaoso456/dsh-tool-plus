//! Standalone busybox-style multi-call CLI for `@xiaoso/dsh-tool-plus`.
//!
//! Supports both explicit subcommand invocation (`dsh-cmds <cmd> [args...]`)
//! and symlink/hardlink `argv[0]` dispatch (`<cmd> [args...]`).

mod cmds;
mod host;
mod human;
mod vfs;

use std::{env, path::Path, process::ExitCode};

fn argv0_stem(arg0: &str) -> Option<&str> {
	let stem = Path::new(arg0).file_stem()?.to_str()?;
	Some(stem)
}

fn main() -> ExitCode {
	let raw: Vec<String> = env::args().collect();
	if let Some(arg0) = raw.first()
		&& let Some(stem) = argv0_stem(arg0)
		&& let Some(code) = cmds::run(stem, &raw[1..])
	{
		return ExitCode::from((code & 0xff) as u8);
	}

	let Some(subcmd) = raw.get(1).map(String::as_str) else {
		eprintln!("usage: dsh-cmds <command> [args...]");
		eprintln!("commands: {}", cmds::COMMAND_NAMES.join(", "));
		return ExitCode::from(2);
	};

	match subcmd {
		"--list" => {
			for name in cmds::COMMAND_NAMES {
				println!("{name}");
			}
			ExitCode::SUCCESS
		},
		"--version" | "-V" => {
			println!("dsh-cmds {}", env!("CARGO_PKG_VERSION"));
			ExitCode::SUCCESS
		},
		"--help" | "-h" => {
			println!("dsh-cmds {} — standalone shell utilities for @xiaoso/dsh-tool-plus", env!("CARGO_PKG_VERSION"));
			println!("usage: dsh-cmds <command> [args...]");
			println!("commands: {}", cmds::COMMAND_NAMES.join(", "));
			ExitCode::SUCCESS
		},
		other => match cmds::run(other, &raw[2..]) {
			Some(code) => ExitCode::from((code & 0xff) as u8),
			None => {
				eprintln!("dsh-cmds: unknown command '{other}'");
				ExitCode::from(127)
			},
		},
	}
}
