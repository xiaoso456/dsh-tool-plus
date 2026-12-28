//! Command registry for the standalone `dsh-cmds` multi-call binary.

pub mod bccmd;
pub mod envsubstcmd;
pub mod freecmd;
pub mod gzip;
pub mod hexdumpcmd;
pub mod revcmd;
pub mod treecmd;
pub mod uuidgencmd;
pub mod zipcmd;

use crate::{host::dispatch, native};

/// All 18 subcommand names exposed by `dsh-cmds` (excludes `strings`, which is
/// built into `@oh-my-pi/pi-natives` >= 19.6.0).
pub const COMMAND_NAMES: &[&str] = &[
	"zip",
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
	"rev",
	"free",
];

/// Dispatch a subcommand by name, returning `None` if unknown.
pub fn run(name: &str, args: &[String]) -> Option<i32> {
	let code = match name {
		"zip" => dispatch::<zipcmd::Zip>(name, args),
		"tree" => dispatch::<treecmd::Tree>(name, args),
		"gzip" | "gunzip" | "zcat" => gzip::run(name, args),
		"envsubst" => dispatch::<envsubstcmd::Envsubst>(name, args),
		"zstd" | "unzstd" | "zstdcat" => native::zstd(name, args),
		"xz" | "unxz" | "xzcat" => native::xz(name, args),
		"bc" => dispatch::<bccmd::Bc>(name, args),
		"uuidgen" => dispatch::<uuidgencmd::Uuidgen>(name, args),
		"hexdump" => dispatch::<hexdumpcmd::Hexdump>(name, args),
		"hd" => dispatch::<hexdumpcmd::Hd>(name, args),
		"rev" => dispatch::<revcmd::Rev>(name, args),
		"free" => dispatch::<freecmd::Free>(name, args),
		_ => return None,
	};
	Some(code)
}
