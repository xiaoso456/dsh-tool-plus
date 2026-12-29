//! `tree` as people and scripts use it, through the compiled binary. What is
//! expected here was taken from tree 2.3.2, except in the tests at the end, whose
//! names start with `unlike`: there the original loses or damages something.

use std::{
	fs,
	io::Write,
	path::PathBuf,
	process::{Command, Stdio},
};

use filetime::FileTime;
use tempfile::TempDir;

/// 2024-01-02 03:04:06, the time of all files.
const THEN: i64 = 1_704_164_646;
const DAY: i64 = 86400;

struct Run {
	code: i32,
	out: String,
	err: String,
}

impl Run {
	/// The names that `-i --noreport` lists, without the operand.
	fn names(&self) -> Vec<&str> {
		self.out.lines().skip(1).collect()
	}
}

/// A directory with some files in it.
struct Bench {
	dir: TempDir,
}

impl Bench {
	fn empty() -> Self {
		Self { dir: tempfile::tempdir().unwrap() }
	}

	/// A small project under `base`.
	fn new() -> Self {
		let bench = Self::empty();
		for (name, size) in [
			("base/a.txt", 12),
			("base/B.txt", 3),
			("base/c.c", 100),
			("base/.hid", 5),
			("base/dir/one.c", 10),
			("base/dir/two.h", 20),
			("base/dir/.h/in", 1),
			("base/dir/sub/x.c", 7),
			("base/dir/sub/deep/y.txt", 9),
			("base/zed/z.c", 4),
		] {
			bench.write(name, "x".repeat(size));
		}
		fs::create_dir(bench.path("base/empty")).unwrap();
		bench
	}

	/// Files with nothing in them.
	fn with(names: &[&str]) -> Self {
		let bench = Self::empty();
		names.iter().for_each(|name| bench.write(name, ""));
		bench
	}

	fn path(&self, name: &str) -> PathBuf {
		self.dir.path().join(name)
	}

	fn write(&self, name: &str, text: impl AsRef<[u8]>) {
		fs::create_dir_all(self.path(name).parent().unwrap()).unwrap();
		fs::write(self.path(name), text).unwrap();
		self.touch(name, 0);
	}

	fn touch(&self, name: &str, days: i64) {
		filetime::set_file_mtime(self.path(name), FileTime::from_unix_time(THEN + days * DAY, 0)).unwrap();
	}

	#[cfg(unix)]
	fn link(&self, target: &str, name: &str) {
		std::os::unix::fs::symlink(target, self.path(name)).unwrap();
	}

	fn run_with(&self, args: &[&str], environment: &[(&str, &str)], input: &str) -> Run {
		let mut command = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"));
		command.arg("tree").args(args).current_dir(self.dir.path());
		for name in [
			"LC_ALL", "LC_CTYPE", "TREE_CHARSET", "TREE_COLORS", "LS_COLORS", "CLICOLOR", "CLICOLOR_FORCE", "NO_COLOR", "GIT_DIR",
		] {
			command.env_remove(name);
		}
		command.env("LANG", "C.UTF-8").env("TZ", "UTC0").env("TERM", "xterm").envs(environment.iter().copied());
		let mut child =
			command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().expect("the program");
		// Nobody reads it in most cases.
		let _ = child.stdin.take().unwrap().write_all(input.as_bytes());
		let output = child.wait_with_output().unwrap();
		let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).replace('\u{a0}', " ");
		Run { code: output.status.code().unwrap(), out: text(&output.stdout), err: text(&output.stderr) }
	}

	fn run(&self, args: &[&str]) -> Run {
		self.run_with(args, &[], "")
	}

	/// What is printed, when nothing goes wrong.
	fn tree(&self, args: &[&str]) -> String {
		let run = self.run(args);
		assert_eq!((run.code, run.err.as_str()), (0, ""), "{args:?}");
		run.out
	}

	/// The names listed below the first operand.
	fn names(&self, args: &[&str]) -> Vec<String> {
		let args = [&["-i", "--noreport"], args].concat();
		self.tree(&args).lines().skip(1).map(str::to_owned).collect()
	}
}

/// Compares outputs that are written here without the line break in front.
#[track_caller]
fn same(out: &str, expected: &str, what: impl std::fmt::Debug) {
	assert_eq!(out, expected.trim_start_matches('\n'), "{what:?}");
}

#[test]
fn shows_what_is_in_a_directory() {
	let bench = Bench::new();
	for (args, expected) in [
		(
			&["base"][..],
			"
base
├── B.txt
├── a.txt
├── c.c
├── dir
│   ├── one.c
│   ├── sub
│   │   ├── deep
│   │   │   └── y.txt
│   │   └── x.c
│   └── two.h
├── empty
└── zed
    └── z.c

6 directories, 8 files
",
		),
		(&["-aL1", "base/dir"], "base/dir\n├── .h\n├── one.c\n├── sub\n└── two.h\n\n3 directories, 2 files\n"),
		(&["-d", "base/dir"], "base/dir\n└── sub\n    └── deep\n\n3 directories\n"),
		(&["-f", "base/zed/"], "base/zed\n└── base/zed/z.c\n\n1 directory, 1 file\n"),
		(&["-fi", "--noreport", "base/zed"], "base/zed\nbase/zed/z.c\n"),
		(&["base/zed/", "base/empty"], "base/zed/\n└── z.c\nbase/empty\n\n1 directory, 1 file\n"),
		(&["base/empty"], "base/empty\n\n0 directories, 0 files\n"),
		// Options may follow what they are about, until there are no more.
		(&["base/zed", "-Q", "--", "base/empty"], "\"base/zed\"\n└── \"z.c\"\n\"base/empty\"\n\n1 directory, 1 file\n"),
		(&["base/a.txt"], "base/a.txt  [error opening dir]\n\n0 directories, 1 file\n"),
	] {
		same(&bench.tree(args), expected, args);
	}
}

#[test]
fn starts_where_it_is() {
	let bench = Bench::with(&["b/c", "a"]);
	same(&bench.tree(&[]), ".\n├── a\n└── b\n    └── c\n\n2 directories, 2 files\n", "no operand");
	same(&bench.tree(&["-f"]), ".\n├── ./a\n└── ./b\n    └── ./b/c\n\n2 directories, 2 files\n", "-f");
}

#[test]
fn goes_on_after_what_is_not_there() {
	let bench = Bench::new();
	let run = bench.run(&["nothing", "base/zed"]);
	assert_eq!(run.code, 2);
	same(&run.out, "nothing  [error opening dir]\nbase/zed\n└── z.c\n\n1 directory, 1 file\n", "a missing operand");
}

#[test]
fn takes_files_by_patterns() {
	let bench = Bench::new();
	let everything = ["B.txt", "a.txt", "c.c", "dir", "one.c", "sub", "deep", "y.txt", "x.c", "two.h", "empty", "zed", "z.c"];
	for (args, expected) in [
		(&["-P", "*.c"][..], &["c.c", "dir", "one.c", "sub", "deep", "x.c", "empty", "zed", "z.c"][..]),
		(&["-P", "*.c", "--prune"], &["c.c", "dir", "one.c", "sub", "x.c", "zed", "z.c"]),
		(&["-P", "*.h|a*", "--prune"], &["a.txt", "dir", "two.h"]),
		(&["-P", "*.h", "-P", "a*", "--prune"], &["a.txt", "dir", "two.h"]),
		(&["-P", "[^a]*.txt", "--prune"], &["B.txt", "dir", "sub", "deep", "y.txt"]),
		(&["-P", "[A-Ca]*", "--prune"], &["B.txt", "a.txt"]),
		(&["-P", "?.txt", "-I", "deep", "--prune"], &["B.txt", "a.txt"]),
		(&["-P", "A*", "--prune"], &[]),
		(&["-P", "A*", "--ignore-case", "--prune"], &["a.txt"]),
		(&["-P", "base", "--matchdirs"], &everything),
		// A slash in a pattern is one in the path; a star does not cross it.
		(&["-P", "dir/*.c", "--prune"], &["dir", "one.c"]),
		(&["-P", "dir/**", "--prune"], &["dir", "one.c", "sub", "deep", "y.txt", "x.c", "two.h"]),
		(&["-P", "dir/**/*.txt", "--prune"], &["dir", "sub", "deep", "y.txt"]),
		(&["-P", "ir/*.c", "--prune"], &[]),
		// Directories go by -I at once, but by -P only if told to.
		(&["-I", "sub|zed|*.txt"], &["c.c", "dir", "one.c", "two.h", "empty"]),
		(&["-I", "dir/sub", "-I", "zed/", "-I", "a.txt/"], &["B.txt", "a.txt", "c.c", "dir", "one.c", "two.h", "empty"]),
		(&["-I", "dir/*"], &["B.txt", "a.txt", "c.c", "dir", "empty", "zed", "z.c"]),
		(&["-P", "sub", "--matchdirs", "--prune"], &["dir", "sub", "deep", "y.txt", "x.c"]),
		(&["-P", "empty", "--matchdirs", "--prune"], &["empty"]),
		(&["-P", "sub", "--matchdirs", "-I", "*.txt", "--prune"], &["dir", "sub", "x.c"]),
		(&["-d", "-P", "zed"], &["dir", "sub", "deep", "empty", "zed"]),
		// Nothing below the last level is looked at.
		(&["--prune", "-L", "1"], &["B.txt", "a.txt", "c.c"]),
		(&["--prune"], &["B.txt", "a.txt", "c.c", "dir", "one.c", "sub", "deep", "y.txt", "x.c", "two.h", "zed", "z.c"]),
		(&["-I", ""], &everything),
	] {
		assert_eq!(bench.names(&[args, &["base"]].concat()), expected, "{args:?}");
	}
}

#[test]
fn puts_names_in_order() {
	let bench = Bench::with(&["v/v1", "v/v10", "v/v2", "v/v1.10", "v/v1.9", "v/v01", "v/a", "v/Z", "v/_x", "o/d1/f", "o/d2/f"]);
	for (name, size, days) in [("t1", 5, 3), ("t2", 5, 1), ("t3", 500_000, 2), ("t4", 1, 0), ("same1", 5, 0), ("same2", 5, 0)] {
		bench.write(&format!("o/{name}"), "x".repeat(size));
		bench.touch(&format!("o/{name}"), days);
	}
	bench.touch("o/d1", 5);
	bench.touch("o/d2", -5);
	for (args, expected) in [
		(&["v"][..], "Z _x a v01 v1 v1.10 v1.9 v10 v2"),
		(&["-v", "v"], "Z _x a v01 v1 v1.9 v1.10 v2 v10"),
		(&["--sort=version", "-r", "v"], "v10 v2 v1.10 v1.9 v1 v01 a _x Z"),
		(&["-t", "o"], "d2 same1 same2 t4 t2 t3 t1 d1"),
		(&["-tr", "o"], "d1 t1 t3 t2 t4 same2 same1 d2"),
		(&["--sort", "MTIME", "--dirsfirst", "o"], "d2 d1 same1 same2 t4 t2 t3 t1"),
		(&["-r", "--dirsfirst", "o"], "d2 d1 t4 t3 t2 t1 same2 same1"),
		(&["-r", "--dirsfirst", "--filesfirst", "o"], "t4 t3 t2 t1 same2 same1 d2 d1"),
		(&["-I", "d*", "--sort=size", "o"], "t3 same1 same2 t1 t2 t4"),
		(&["-I", "d*", "--sort=size", "-r", "o"], "t4 t2 t1 same2 same1 t3"),
	] {
		assert_eq!(bench.names(&[&["-L", "1"], args].concat()).join(" "), expected, "{args:?}");
	}
}

#[test]
fn tells_sizes_and_times() {
	let bench = Bench::new();
	bench.write("size/a", "x".repeat(1023));
	bench.write("size/b", "x".repeat(10188));
	bench.write("size/c", "x".repeat(1_500_000));
	for (args, expected) in [
		(&["-s"][..], "[       1023]  a\n[      10188]  b\n[    1500000]  c\n"),
		(&["-h"], "[1023]  a\n[ 10K]  b\n[1.4M]  c\n"),
		(&["--si"], "[1.0k]  a\n[ 10k]  b\n[1.5M]  c\n"),
		(&["-D"], "[Jan  2  2024]  a\n[Jan  2  2024]  b\n[Jan  2  2024]  c\n"),
		(&["-sD", "--timefmt=%F %T", "-I", "[bc]"], "[       1023 2024-01-02 03:04:06]  a\n"),
		(&["--timefmt", "%s %j|%e %% %Q", "-I", "[bc]"], "[1704164646 002| 2 % %Q]  a\n"),
	] {
		let out = bench.tree(&[args, &["-i", "--noreport", "size"]].concat());
		same(out.split_once('\n').unwrap().1, expected, args);
	}
	let recent = bench.path("base/a.txt");
	filetime::set_file_mtime(&recent, FileTime::now()).unwrap();
	let line = bench.names(&["-D", "-P", "a.txt", "-L", "1", "base"]).swap_remove(0);
	assert!(line.len() == "[Jan  2 03:04]  a.txt".len() && line.contains(':'), "{line}");
}

/// Directories have a size of their own, which depends on the file system.
#[test]
fn adds_sizes_up() {
	let bench = Bench::new();
	let size = |line: &str| line.split(['[', ']']).nth(1).unwrap().trim().parse::<u64>().unwrap();
	let own = |name: &str| size(&bench.tree(&["-s", "-L", "1", name]));
	let deep = own("base/dir/sub/deep") + 9;
	let sub = own("base/dir/sub") + deep + 7;
	let out = bench.tree(&["--du", "base/dir"]);
	let sizes: Vec<_> = out.lines().take(6).map(size).collect();
	assert_eq!(sizes, [own("base/dir") + sub + 30, 10, sub, deep, 9, 7], "{out}");
	assert!(out.ends_with(&format!("{:>12} bytes used in 3 directories, 4 files\n", sizes[0])), "{out}");
	let sorted = bench.names(&["--du", "--sort=size", "-I", "deep", "-P", "*.txt|dir", "--matchdirs", "base"]);
	assert!(sorted.iter().position(|line| line.ends_with(" a.txt")) > sorted.iter().position(|line| line.ends_with(" dir")));
}

#[test]
fn draws_lines_in_many_ways() {
	let bench = Bench::with(&["t/a/b", "t/c"]);
	for (args, expected) in [
		(&["--charset=ascii"][..], "t\n|-- a\n|   `-- b\n`-- c\n"),
		(&["--charset", "nonsense"], "t\n|-- a\n|   `-- b\n`-- c\n"),
		(&["--charset=latin1"], "t\n|-- a\n|   &middot;-- b\n&middot;-- c\n"),
		(&["-A"], "t\n\u{1b}(0tqq\u{1b}(B a\n\u{1b}(0x  \u{1b}(B \u{1b}(0mqq\u{1b}(B b\n\u{1b}(0mqq\u{1b}(B c\n"),
		(&["--compress=2"], "t\n├─ a\n│  └─ b\n└─ c\n"),
		(&["--compress", "3"], "t\n├ a\n│ └ b\n└ c\n"),
		(&["--compress=-1"], "t\n├──a\n│  └──b\n└──c\n"),
		(&["--compress=-3"], "t\n├a\n│└b\n└c\n"),
		(&["--compress=4"], "t\na\nb\nc\n"),
		(&["-i"], "t\na\nb\nc\n"),
	] {
		same(&bench.tree(&[args, &["--noreport", "t"]].concat()), expected, args);
	}
	for (environment, corner) in
		[(("LANG", "C"), "`-- c"), (("LC_ALL", "POSIX"), "`-- c"), (("TREE_CHARSET", "ascii"), "`-- c"), (("LC_ALL", "de_DE.UTF-8"), "└── c")]
	{
		// A locale that is not installed is no locale to the original.
		if environment.1 != "de_DE.UTF-8" || cfg!(windows) {
			let out = bench.run_with(&["--noreport", "t"], &[environment], "").out;
			assert_eq!(out.lines().last(), Some(corner), "{environment:?}");
		}
	}
	let out = bench.tree(&["-s", "--metafirst", "-P", "c", "--noreport", "t"]);
	assert_eq!(out.lines().last(), Some("[          0]  └── c"));
}

#[test]
fn writes_names() {
	let bench = Bench::with(&["n/sp ace", "n/é中"]);
	for (args, expected) in [
		(&[][..], ["sp ace", "é中"]),
		(&["-Q"], ["\"sp ace\"", "\"é中\""]),
		(&["-N"], ["sp ace", "é中"]),
		(&["-q"], ["sp ace", "é中"]),
	] {
		assert_eq!(bench.names(&[args, &["n"]].concat()), expected, "{args:?}");
	}
	let ascii = |args: &[&str]| bench.run_with(args, &[("LC_ALL", "C")], "").out;
	assert_eq!(ascii(&["-i", "--noreport", "n"]), "n\nsp\\ ace\n\\303\\251\\344\\270\\255\n");
	assert_eq!(ascii(&["-iQ", "--noreport", "n"]), "\"n\"\n\"sp ace\"\n\"\\303\\251\\344\\270\\255\"\n");
}

#[cfg(unix)]
#[test]
fn writes_names_that_are_hard_to_print() {
	let bench = Bench::with(&["n/new\nline", "n/esc\u{1b}[31m", "n/tab\t", "n/del\u{7f}", "n/back\\slash"]);
	for (args, expected) in [
		(&[][..], ["back\\slash", "del\\177", "esc\\033[31m", "new\\012line", "tab\\011"]),
		(&["-q"], ["back\\slash", "del?", "esc?[31m", "new?line", "tab?"]),
	] {
		assert_eq!(bench.names(&[args, &["n"]].concat()), expected, "{args:?}");
	}
	assert_eq!(bench.names(&["-N", "n"]).join("\n"), "back\\slash\ndel\u{7f}\nesc\u{1b}[31m\nnew\nline\ntab\t");
	let run = bench.run_with(&["-i", "--noreport", "n"], &[("LC_ALL", "C")], "");
	assert_eq!(run.names(), ["back\\\\slash", "del\\177", "esc\\033[31m", "new\\nline", "tab\\t"]);
}

#[cfg(unix)]
mod links {
	use super::*;

	fn bench() -> Bench {
		let bench = Bench::with(&["links/real/in.txt", "links/real/sub/s.txt", "out/one"]);
		for (target, name) in [("real", "ld"), ("..", "real/up"), ("real/in.txt", "lf"), ("gone", "broken"), ("../out", "out")] {
			bench.link(target, &format!("links/{name}"));
		}
		bench
	}

	#[test]
	fn are_shown_with_their_targets() {
		let bench = bench();
		let expected = "
links
├── broken -> gone
├── ld -> real
├── lf -> real/in.txt
├── out -> ../out
└── real
    ├── in.txt
    ├── sub
    │   └── s.txt
    └── up -> ..

6 directories, 4 files
";
		same(&bench.tree(&["links"]), expected, "links");
		same(&bench.tree(&["links/ld", "-L", "1"]), "links/ld\n├── in.txt\n├── sub\n└── up -> ..\n\n3 directories, 1 file\n", "an operand");
		assert_eq!(bench.names(&["-d", "-L", "1", "links"]), ["ld -> real", "out -> ../out", "real"]);
		assert_eq!(bench.names(&["-F", "-L", "1", "links"]), ["broken -> gone", "ld -> real/", "lf -> real/in.txt", "out -> ../out/", "real/"]);
		// They count as directories, but there is nothing in them to keep.
		assert_eq!(bench.names(&["--prune", "links"]), ["broken -> gone", "lf -> real/in.txt", "real", "in.txt", "sub", "s.txt"]);
	}

	#[test]
	fn are_followed_once() {
		let bench = bench();
		let expected = "
links
├── broken -> gone
├── ld -> real
│   ├── in.txt
│   ├── sub
│   │   └── s.txt
│   └── up -> ..  [recursive, not followed]
├── lf -> real/in.txt
├── out -> ../out
│   └── one
└── real
    ├── in.txt
    ├── sub
    │   └── s.txt
    └── up -> ..  [recursive, not followed]

8 directories, 7 files
";
		same(&bench.tree(&["-l", "links"]), expected, "-l");
		assert_eq!(bench.names(&["-l", "-L", "2", "-I", "real|*.txt", "links"]), ["broken -> gone", "ld -> real", "sub", "up -> ..", "lf -> real/in.txt", "out -> ../out", "one"]);
	}
}

/// What the system gave a link: everything on Linux, what the umask leaves on macOS.
#[cfg(unix)]
fn link_permissions(path: &std::path::Path) -> String {
	use std::os::unix::fs::PermissionsExt;
	let mode = fs::symlink_metadata(path).unwrap().permissions().mode();
	"rwxrwxrwx".char_indices().map(|(at, letter)| if mode & (0o400 >> at) == 0 { '-' } else { letter }).collect()
}

#[cfg(unix)]
#[test]
fn tells_kinds_and_permissions() {
	use std::os::unix::{fs::PermissionsExt, net::UnixListener};
	let bench = Bench::with(&["k/d/f", "k/plain", "k/run", "k/setuid", "k/setgid", "k/sticky/f"]);
	for (name, mode) in [("d", 0o755), ("plain", 0o640), ("run", 0o755), ("setuid", 0o4755), ("setgid", 0o2644), ("sticky", 0o1777)] {
		fs::set_permissions(bench.path(&format!("k/{name}")), fs::Permissions::from_mode(mode)).unwrap();
	}
	let _socket = UnixListener::bind(bench.path("k/socket")).unwrap();
	fs::set_permissions(bench.path("k/socket"), fs::Permissions::from_mode(0o755)).unwrap();
	bench.link("run", "k/link");
	let link = format!("[l{}]  link -> run*", link_permissions(&bench.path("k/link")));
	let expected = [
		"[drwxr-xr-x]  d/", link.as_str(), "[-rw-r-----]  plain", "[-rwxr-xr-x]  run*", "[-rw-r-Sr--]  setgid",
		"[-rwsr-xr-x]  setuid*", "[srwxr-xr-x]  socket=", "[drwxrwxrwt]  sticky/",
	];
	assert_eq!(bench.names(&["-pF", "-L", "1", "k"]), expected);

	use std::os::unix::fs::MetadataExt;
	let metadata = fs::metadata(bench.path("k/plain")).unwrap();
	let line = bench.names(&["--inodes", "--device", "-P", "plain", "-I", "d|sticky", "k"]).swap_remove(0);
	assert_eq!(line, format!("[{:>7} {:>3}]  plain", metadata.ino(), metadata.dev()));
	let owners = bench.names(&["-ug", "/", "-L", "1", "-d", "-P", "zz"]);
	assert!(owners.iter().any(|line| line.starts_with("[root     ")), "{owners:?}");
}

#[test]
fn colours_names() {
	let bench = Bench::with(&["t/d/x", "t/a.zip", "t/b.c", "t/n"]);
	let colours = |args: &[&str], environment: &[(&str, &str)]| {
		let out = bench.run_with(&[&["-i", "--noreport", "-L", "1", "t"], args].concat(), environment, "").out;
		out.replace('\u{1b}', "^").lines().map(str::to_owned).collect::<Vec<_>>().join(" ")
	};
	let usual = "^[01;34mt^[0m ^[01;31ma.zip^[0m ^[00mb.c^[0m ^[01;34md^[0m ^[00mn^[0m";
	let plain = "t a.zip b.c d n";
	let own = ("LS_COLORS", "di=32:*.c=35:*.zip=1:ex=4");
	let owned = "^[32mt^[0m ^[1ma.zip^[0m ^[35mb.c^[0m ^[32md^[0m n";
	for (args, environment, expected) in [
		(&["-C"][..], &[][..], usual),
		(&["-C"], &[own], owned),
		(&["-Cn"], &[own], owned),
		(&["-C"], &[own, ("TREE_COLORS", "fi=7")], "t ^[7ma.zip^[0m ^[7mb.c^[0m d ^[7mn^[0m"),
		(&["-C"], &[("LS_COLORS", "di=32:lc=<:rc=>:ec=E")], "<32>tE a.zip b.c <32>dE n"),
		(&["-C"], &[("NO_COLOR", "1")], usual),
		// Not to a pipe unless something says so.
		(&[], &[own], plain),
		(&[], &[own, ("CLICOLOR_FORCE", "1")], owned),
		(&[], &[own, ("CLICOLOR_FORCE", "1"), ("NO_COLOR", "1")], plain),
		(&["-n"], &[own, ("CLICOLOR_FORCE", "1")], plain),
	] {
		assert_eq!(colours(args, environment), expected, "{args:?} {environment:?}");
	}
}

/// Where the lines break is of no matter.
fn squeezed(text: &str) -> String {
	text.lines().map(str::trim_start).collect::<String>().replace("\": \"", "\":\"").replace(",    {", ",{")
}

#[test]
fn writes_json() {
	let bench = Bench::with(&["t/d/x y", "t/é"]);
	bench.write("t/n", "1234");
	fs::create_dir(bench.path("t/none")).unwrap();
	let file = |name: &str, more: &str| format!("{{\"type\":\"file\",\"name\":\"{name}\"{more}}}");
	let folder = |name: &str, contents: &str| format!("{{\"type\":\"directory\",\"name\":\"{name}\"{contents}}}");
	let report = "{\"type\":\"report\",\"directories\":3,\"files\":3}";
	let whole = folder("t", &format!(",\"contents\":[{},{},{},{}]", folder("d", &format!(",\"contents\":[{}]", file("x y", ""))), file("n", ""), folder("none", ""), file("é", "")));
	assert_eq!(squeezed(&bench.tree(&["-J", "t"])), format!("[{whole},{report}]"));
	assert_eq!(bench.tree(&["-Ji", "t"]), format!("[{whole},{report}]\n"));
	assert_eq!(squeezed(&bench.tree(&["-J", "--noreport", "t"])), format!("[{whole}]"));
	let one = |args: &[&str]| squeezed(&bench.tree(&[&["-J", "--noreport", "-I", "d|é|none", "t"], args].concat()));
	for (args, more) in [
		(&["-h"][..], ",\"size\":\"4\""),
		(&["-s"], ",\"size\":4"),
		(&["--timefmt=%F"], ",\"time\":\"2024-01-02\""),
	] {
		let out = one(args);
		assert!(out.contains(&file("n", more)), "{args:?} {out}");
	}
	assert!(one(&["-f"]).contains(&file("t/n", "")));
	let missing = bench.run(&["-J", "nothing"]);
	let expected = "[{\"type\":\"unknown\",\"name\":\"nothing\",\"contents\":[{\"error\":\"error opening dir\"}]},{\"type\":\"report\",\"directories\":0,\"files\":0}]";
	assert_eq!((missing.code, squeezed(&missing.out).as_str()), (2, expected));
}

#[test]
fn writes_xml() {
	let bench = Bench::with(&["t/d/x", "t/a&b'"]);
	let tree = "<directory name=\"t\"><file name=\"a&amp;b'\"></file><directory name=\"d\"><file name=\"x\"></file></directory></directory>";
	let report = "<report><directories>2</directories><files>2</files></report>";
	let expected = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><tree>{tree}{report}</tree>");
	assert_eq!(squeezed(&bench.tree(&["-X", "t"])), expected);
	assert_eq!(bench.tree(&["-Xi", "t"]), expected);
	let out = bench.tree(&["-X", "-s", "--timefmt=%F", "-P", "x", "--prune", "--charset=latin1", "t/d"]);
	assert!(out.starts_with("<?xml version=\"1.0\" encoding=\"latin1\"?>\n"), "{out}");
	assert!(out.contains("\n        <file name=\"x\" size=\"0\" time=\"2024-01-02\"></file>\n"), "{out}");
	// The last format counts.
	assert!(bench.tree(&["-X", "-J", "t"]).starts_with('['));
}

#[test]
fn writes_pages() {
	let bench = Bench::with(&["t/d/x y", "t/a&b"]);
	let links = |args: &[&str]| {
		let out = bench.tree(args);
		let lines = out.lines().filter_map(|line| line.split_once("href=\"")?.1.split_once("</a>"));
		lines.map(|(link, _)| link.replace("\">", " ")).collect::<Vec<_>>()
	};
	assert_eq!(links(&["-H", "http://h/", "t"]), ["http://h/t/ t", "http://h/t/a%26b a&amp;b", "http://h/t/d/ d", "http://h/t/d/x%20y x y"]);
	assert_eq!(links(&["-H", "-http://h", "t/d"]), ["http://h/ t/d", "http://h/x%20y x y"]);
	assert!(links(&["-H", ".", "--nolinks", "t"]).is_empty());
	let out = bench.tree(&["-H", ".", "-T", "What is here", "-C", "t"]);
	for part in ["<title>What is here</title>", "charset=UTF-8", "<a class=\"DIR\" href=\".t/d/\">d</a><br>", "2 directories, 2 files"] {
		assert!(out.contains(part), "{part}: {out}");
	}
	bench.write("start", "START\n");
	bench.write("end", "END\n");
	let out = bench.tree(&["-H", ".", "--hintro=start", "--houtro", "end", "--noreport", "t/d"]);
	assert_eq!(out, "START\n\t<a href=\".t/d/\">t/d</a><br>\n\t└──&nbsp;<a href=\".t/d/x%20y\">x y</a><br>\nEND\n");
}

#[test]
fn makes_pages_level_by_level() {
	let bench = Bench::with(&["a/b/c/file"]);
	bench.tree(&["-R", "-L", "1", "-H", "http://h/", "-o", "00Tree.html", "a"]);
	let page = |name: &str| fs::read_to_string(bench.path(name)).unwrap_or_else(|error| panic!("{name}: {error}"));
	assert!(page("00Tree.html").contains("href=\"http://h/a/b/00Tree.html\">b</a>"));
	assert!(page("a/b/00Tree.html").contains("href=\"http://h/a/b/c/00Tree.html\">c</a>"));
	assert!(page("a/b/c/00Tree.html").contains(">file</a>"));
	assert!(!bench.path("a/00Tree.html").exists());
}

#[test]
fn condenses_and_limits() {
	let bench = Bench::with(&["t/a/b/c/end", "t/x/y/one", "t/x/y/two", "t/p/q/s", "t/p/w"]);
	fs::create_dir_all(bench.path("t/e1/e2")).unwrap();
	let expected = "
t
├── a/b/c
│   └── end
├── e1/e2
├── p
│   ├── q
│   │   └── s
│   └── w
└── x/y
    ├── one
    └── two

10 directories, 5 files
";
	same(&bench.tree(&["--condense", "t"]), expected, "--condense");
	assert_eq!(bench.names(&["--condense", "-L", "2", "-f", "t"]), ["t/a/b", "t/e1/e2", "t/p", "t/p/q", "t/p/w", "t/x/y"]);
	assert_eq!(bench.names(&["--condense", "-P", "s", "--prune", "t"]), ["p/q", "s"]);
	let limited = "t/p  [2 entries exceeds filelimit, not opening dir]\nt/a/b\n└── c\n    └── end\n\n3 directories, 1 file\n";
	same(&bench.tree(&["--filelimit", "1", "t/p", "t/a/b"]), limited, "--filelimit");
	// Only those that would be listed are counted.
	assert_eq!(bench.names(&["--filelimit=1", "-I", "w", "t/p"]), ["q", "s"]);
}

#[test]
fn reads_paths_from_files() {
	let bench = Bench::empty();
	bench.write("list", "a/b/c.txt\r\na/b/d.txt\nz\n./dot/x\n/abs//y\na/\nq/r/\n.hidden\nl -> target\n");
	let expected = "
list
├── a
│   └── b
│       ├── c.txt
│       └── d.txt
├── abs
│   └── y
├── dot
│   └── x
├── l -> target
├── q
│   └── r
└── z

7 directories, 6 files
";
	same(&bench.tree(&["--fromfile", "list"]), expected, "--fromfile");
	assert_eq!(bench.names(&["--fromfile", "-U", "-L", "1", "list"]), ["a", "z", "dot", "abs", "q", "l -> target"]);
	assert_eq!(bench.names(&["--fromfile", "-P", "*.txt", "--prune", "-f", "list"]), ["list/a", "list/a/b", "list/a/b/c.txt", "list/a/b/d.txt"]);
	assert_eq!(bench.names(&["--fromfile", "-d", "-F", "list"]), ["a", "b", "abs", "dot", "q", "r"]);
	let run = bench.run_with(&["-J", "--fromfile", "--fflinks", "--noreport", "."], &[], "x -> y\n");
	assert_eq!(squeezed(&run.out), "[{\"type\":\"directory\",\"name\":\".\",\"contents\":[{\"type\":\"link\",\"name\":\"x\",\"target\":\"y\"}]}]");
	// What tree itself prints with -fi can be read back.
	let project = Bench::new();
	let paths = project.tree(&["-fi", "--noreport", "base"]);
	let again = project.run_with(&["--fromfile", "."], &[], &paths).out;
	let direct = project.tree(&["base"]);
	let without = |text: &str| text.lines().filter(|line| line.contains('─')).map(|line| line.split("── ").last().unwrap().to_owned()).collect::<Vec<_>>();
	assert_eq!(without(&again)[1..], without(&direct)[..]);
}

#[test]
fn goes_as_deep_as_it_must() {
	let bench = Bench::empty();
	let path = ["d"; 2000].join("/");
	for option in ["-i", "--du", "--prune", "--condense"] {
		let run = bench.run_with(&["--fromfile", option], &[], &path);
		assert!(run.code == 0 && run.out.ends_with("2000 directories, 1 file\n"), "{option}: {}", run.err);
	}
}

#[test]
fn reads_names_behind_tabs() {
	let bench = Bench::empty();
	let run = bench.run_with(&["--fromtabfile"], &[], "top\n\tone\n\t\tdeep\n\ttwo\nlast\n");
	same(&run.out, ".\n├── last\n└── top\n    ├── one\n    │   └── deep\n    └── two\n\n3 directories, 3 files\n", "--fromtabfile");
	let run = bench.run_with(&["--fromtabfile", "--noreport", "."], &[], "a\n\t\t\tb\nc\n\n\td\n");
	same(&run.out, ".\n├── a\n└── c\n    └── d\n", "a jump");
	assert!(run.err.contains("[b] on line 2"), "{}", run.err);
}

#[test]
fn leaves_out_what_git_ignores() {
	let bench = Bench::with(&[
		"g/.git/HEAD", "g/a.log", "g/keep.log", "g/build/b", "g/sub/build/b", "g/out/o", "g/sub/out", "g/src/a.tmp", "g/src/s/b.tmp",
		"g/sub/cache/c", "g/foo/f/g", "g/doc/x", "g/doc/y/x", "g/doc/z", "g/excluded", "g/sub/a.log", "g/sub/n.txt",
	]);
	bench.write("g/.gitignore", "# comment\n*.log\n!keep.log\n/build\nout/\nsrc/*.tmp\n**/cache\r\nfoo/**\ndoc/**/x\n");
	bench.write("g/.git/info/exclude", "excluded\n");
	bench.write("g/sub/.gitignore", "n.txt\n!a.log\n");
	let expected = ["doc", "doc/y", "doc/z", "foo", "keep.log", "src", "src/s", "src/s/b.tmp", "sub", "sub/a.log", "sub/build", "sub/build/b", "sub/out"];
	let expected: Vec<_> = expected.iter().map(|name| format!("g/{name}")).collect();
	assert_eq!(bench.names(&["-f", "--gitignore", "g"]), expected);
	bench.write("rules", "sub/\n");
	assert_eq!(bench.names(&["-L", "1", "--gitfile=rules", "g"]), ["doc", "foo", "keep.log", "src"]);
}

#[test]
fn shows_comments() {
	let bench = Bench::with(&["i/a", "i/b.c", "i/sub/in", "i/sub/other", "i/zz"]);
	bench.write("i/.info", "# comment\na\n\tAbout a\nsub\n\tThe sub\n\tof two\n*.c\nz*\n\tMany\nsub/in\n\tDeep\n");
	bench.write("i/sub/.info", "other\n\tFrom sub\n");
	let expected = "
i
├── a
│    { About a
├── b.c
│    { Many
├── sub
│    ⎧ The sub
│    ⎩ of two
│   ├── in
│   │    { Deep
│   └── other
│        { From sub
└── zz
     { Many

2 directories, 5 files
";
	same(&bench.tree(&["--info", "i"]), expected, "--info");
	let ascii = bench.tree(&["--info", "--charset=ascii", "-s", "--metafirst", "-P", "a", "--prune", "i"]);
	assert!(ascii.contains("\n[          0]  `-- a\n                    [ About a\n"), "{ascii}");
	assert!(bench.tree(&["--info", "-J", "i"]).contains("\"name\":\"sub\",\"info\":\"The sub\\nof two\""));
	bench.write("elsewhere", "i/zz\n\tFrom outside\n");
	assert!(bench.tree(&["--infofile=elsewhere", "-I", "sub", "i"]).contains("zz\n"));
}

#[test]
fn makes_names_links() {
	let bench = Bench::with(&["t/a b"]);
	let out = bench.tree(&["--hyperlink", "--authority=h", "--noreport", "t"]);
	let lines: Vec<_> = out.lines().collect();
	assert!(lines[0].starts_with("\u{1b}]8;;file://h") && lines[0].ends_with("/t/\u{1b}\\t\u{1b}]8;;\u{1b}\\"), "{out:?}");
	assert!(lines[1].starts_with("└── \u{1b}]8;;file://h") && lines[1].ends_with("/t/a%20b\u{1b}\\a b\u{1b}]8;;\u{1b}\\"), "{out:?}");
}

#[test]
fn writes_to_a_file() {
	let bench = Bench::with(&["t/a"]);
	assert_eq!(bench.tree(&["-o", "out", "t"]), "");
	let out = String::from_utf8(fs::read(bench.path("out")).unwrap()).unwrap();
	same(&out, "t\n└── a\n\n1 directory, 1 file\n", "-o");
	let run = bench.run(&["-o", "no/where", "t"]);
	assert_eq!((run.code, run.err.as_str()), (1, "tree: invalid filename 'no/where'\n"));
}

#[test]
fn says_what_is_wrong_with_a_command_line() {
	let bench = Bench::with(&["t/a"]);
	for (args, message) in [
		(&["-L", "0"][..], "tree: Invalid level, must be greater than 0."),
		(&["-L", "x"], "tree: Invalid level, must be greater than 0."),
		(&["-L"], "tree: Missing argument to -L option."),
		(&["--timefmt"], "tree: Missing argument to --timefmt"),
		(&["--sort=foo"], "tree: Sort type 'foo' not valid, should be one of:"),
		(&["-Y"], "tree: Invalid argument -`Y'."),
		(&["--nosuch"], "tree: Invalid argument `--nosuch'."),
		(&["--du=1"], "tree: Invalid argument `--du=1'."),
		(&["--gitfile", "nofile"], "tree: Could not load gitignore file"),
		(&["--infofile=nofile"], "tree: Could not load infofile"),
	] {
		let run = bench.run(args);
		assert_eq!((run.code, run.err.lines().next().unwrap_or_default().trim_end(), run.names().is_empty()), (1, message, true), "{args:?}");
	}
	assert!(bench.tree(&["t", "--help"]).starts_with("usage: tree ["));
	assert!(bench.tree(&["--version"]).starts_with("tree "));
}

#[test]
fn takes_options_back() {
	let bench = Bench::with(&["t/a", "t/.b"]);
	assert_eq!(bench.names(&["-a", "-a", "t"]), [".b", "a"]);
	assert_eq!(bench.names(&["--opt-toggle", "-a", "-a", "t"]), ["a"]);
}

#[cfg(unix)]
#[test]
fn tells_what_cannot_be_read() {
	use std::os::unix::fs::PermissionsExt;
	let bench = Bench::with(&["d/no/x", "d/yes/x"]);
	fs::set_permissions(bench.path("d/no"), fs::Permissions::from_mode(0)).unwrap();
	// Nothing is closed to root.
	if fs::read_dir(bench.path("d/no")).is_err() {
		let run = bench.run(&["d"]);
		same(&run.out, "d\n├── no  [error opening dir]\n└── yes\n    └── x\n\n3 directories, 1 file\n", "a closed directory");
		assert_eq!(run.code, 2);
	}
	fs::set_permissions(bench.path("d/no"), fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn unlike_the_original_documents_are_sound_after_errors() {
	let bench = Bench::with(&["t/a"]);
	let run = bench.run(&["-J", "nothing", "t"]);
	let expected = "[{\"type\":\"unknown\",\"name\":\"nothing\",\"contents\":[{\"error\":\"error opening dir\"}]},\
	                {\"type\":\"directory\",\"name\":\"t\",\"contents\":[{\"type\":\"file\",\"name\":\"a\"}]},\
	                {\"type\":\"report\",\"directories\":1,\"files\":1}]";
	assert_eq!((run.code, squeezed(&run.out).as_str()), (2, expected));
}

#[test]
fn unlike_the_original_addresses_take_all_names() {
	let bench = Bench::with(&["t/é"]);
	assert!(bench.tree(&["-H", ".", "t"]).contains("href=\".t/%C3%A9\""));
	assert!(bench.tree(&["-H", ".", "-f", "t"]).contains("href=\".t/%C3%A9\">t/é<"));
	assert!(bench.tree(&["--hyperlink", "t"]).contains("/t/%C3%A9\u{1b}\\"));
	assert!(bench.tree(&["-H", ".", "-T", "<b>", "t"]).contains("<title>&lt;b&gt;</title>"));
}

#[test]
fn unlike_the_original_ignore_files_above_count() {
	let bench = Bench::with(&["g/.git/HEAD", "g/s/a.log", "g/s/top", "g/s/only", "g/s/b"]);
	bench.write("g/.gitignore", "*.log\n/s/only\n");
	bench.write("g/s/.gitignore", "/top\n");
	assert_eq!(bench.names(&["--gitignore", "g/s"]), ["b"]);
}

#[test]
fn unlike_the_original_odd_patterns_are_taken_as_written() {
	let bench = Bench::with(&["t/a.c", "t/b.h", "t/[a"]);
	for (pattern, expected) in [("**.c", &["a.c"][..]), ("[a", &["[a"]), ("b.h|", &["b.h"]), ("[]ab].c", &["a.c"])] {
		assert_eq!(bench.names(&["-P", pattern, "t"]), expected, "{pattern}");
	}
	// Without --matchdirs a pattern is for files, with --prune too.
	assert!(bench.names(&["-P", "t", "--prune", "t"]).is_empty());
}

#[test]
fn unlike_the_original_limits_go_with_sizes() {
	let bench = Bench::with(&["t/d/a", "t/d/b"]);
	let names = bench.names(&["--filelimit=1", "--du", "t"]);
	assert!(names[0].ends_with("d  [2 entries exceeds filelimit, not opening dir]"), "{names:?}");
}

#[test]
fn unlike_the_original_what_is_missing_here_is_refused() {
	let bench = Bench::with(&["t/a"]);
	let missing: &[&str] = if cfg!(windows) { &["--acl", "--selinux", "-u", "-g"] } else { &["--acl", "--selinux"] };
	for option in missing {
		let run = bench.run(&[option, "t"]);
		assert!(run.code == 1 && run.err.contains(option) && run.out.is_empty(), "{option}");
	}
}
