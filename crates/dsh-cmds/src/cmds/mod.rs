//! Command registry for the standalone `dsh-cmds` multi-call binary.

pub mod bc;
pub mod envsubst;
pub mod free;
pub mod gzip;
pub mod hexdump;
pub mod rev;
pub mod tree;
pub mod unzip;
pub mod uuidgen;
pub mod zip;

use crate::native;

/// All 21 subcommand names exposed by `dsh-cmds` (excludes `strings`, which is
/// built into `@oh-my-pi/pi-natives` >= 19.6.0).
pub const COMMAND_NAMES: &[&str] = &[
	"zip",
	"unzip",
	"zipinfo",
	"tree",
	"gzip",
	"gunzip",
	"zcat",
	"envsubst",
	"zstd",
	"unzstd",
	"zstdcat",
	"xz",
	"unxz",
	"xzcat",
	"bc",
	"uuidgen",
	"hexdump",
	"hd",
	"xxd",
	"rev",
	"free",
];

/// Dispatch a subcommand by name, returning `None` if unknown.
pub fn run(name: &str, args: &[String]) -> Option<i32> {
	let code = match name {
		"zip" => zip::run(args),
		"unzip" | "zipinfo" => unzip::run(name, args),
		"tree" => tree::run(args),
		"gzip" | "gunzip" | "zcat" => gzip::run(name, args),
		"envsubst" => envsubst::run(name, args),
		"zstd" | "unzstd" | "zstdcat" => native::zstd(name, args),
		"xz" | "unxz" | "xzcat" => native::xz(name, args),
		"bc" => bc::run(name, args),
		"uuidgen" => uuidgen::run(name, args),
		"hexdump" | "hd" => hexdump::run(name, args),
		"xxd" => native::xxd(name, args),
		"rev" => rev::run(name, args),
		"free" => free::run(name, args),
		_ => return None,
	};
	Some(code)
}
