//! Command registry for the standalone `dsh-cmds` multi-call binary.

pub mod bccmd;
pub mod envsubstcmd;
pub mod freecmd;
pub mod gzipcmd;
pub mod hexdumpcmd;
pub mod revcmd;
pub mod treecmd;
pub mod uuidgencmd;
pub mod xzcmd;
pub mod zipcmd;
pub mod zstdcmd;

use crate::host::dispatch;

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
		"gzip" | "gunzip" | "zcat" => dispatch::<gzipcmd::Gzip>(name, args),
		"envsubst" => dispatch::<envsubstcmd::Envsubst>(name, args),
		"zstd" | "unzstd" | "zstdcat" => dispatch::<zstdcmd::Zstd>(name, args),
		"xz" | "unxz" | "xzcat" => dispatch::<xzcmd::Xz>(name, args),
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
