//! `zip` as scripts use it, through the compiled binary. What is expected here
//! was taken from zip 3.0 of Info-ZIP, the one on Linux. It differs on purpose
//! in the order within a directory, which is sorted here, and where that one
//! crashes, damages files, or splits and repairs archives.

use std::{
	fs::{self, File, OpenOptions},
	io::{Cursor, Read, Write},
	path::PathBuf,
	process::{Command, Stdio},
};

use chrono::TimeZone;
use filetime::FileTime;
use tempfile::TempDir;
use zip::{CompressionMethod, ZipArchive};

/// 2024-01-02 03:04:06 where the test runs, the time of all files: an archive
/// keeps local time, and `-t` takes local dates.
fn then() -> i64 {
	chrono::Local.with_ymd_and_hms(2024, 1, 2, 3, 4, 6).unwrap().timestamp()
}

const DAY: i64 = 86400;

struct Run {
	code: i32,
	out: Vec<u8>,
	/// Standard output and then standard error.
	said: String,
}

/// A directory with some files in it.
struct Bench {
	dir: TempDir,
}

impl Bench {
	fn new() -> Self {
		let bench = Self { dir: tempfile::tempdir().unwrap() };
		for directory in ["dir/sub", "empty"] {
			fs::create_dir_all(bench.path(directory)).unwrap();
		}
		for (name, text) in [
			("a.txt", "hello zip\n".repeat(50)),
			("b.txt", "b\n".to_owned()),
			("n.c", "int x;\n".to_owned()),
			("dir/.hid", "hidden\n".to_owned()),
			("dir/c.txt", "c\n".repeat(50)),
			("dir/sub/d.c", "d\n".to_owned()),
		] {
			bench.write(name, text);
		}
		bench
	}

	fn path(&self, name: &str) -> PathBuf {
		self.dir.path().join(name)
	}

	fn write(&self, name: &str, bytes: impl AsRef<[u8]>) {
		fs::write(self.path(name), bytes).unwrap();
		self.touch(name, 0);
	}

	fn touch(&self, name: &str, days: i64) {
		filetime::set_file_mtime(self.path(name), FileTime::from_unix_time(then() + days * DAY, 0)).unwrap();
	}

	fn read(&self, name: &str) -> Vec<u8> {
		fs::read(self.path(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
	}

	fn has(&self, name: &str) -> bool {
		self.path(name).exists()
	}

	fn command(&self, args: &[&str]) -> Command {
		let mut command = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"));
		command.arg("zip").args(args).current_dir(self.dir.path());
		command.env_remove("ZIP").env_remove("ZIPOPT").env("TZ", "UTC0");
		command
	}

	fn finish(mut command: Command, input: &[u8]) -> Run {
		let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
		let mut stdin = child.stdin.take().unwrap();
		let input = input.to_vec();
		let writer = std::thread::spawn(move || stdin.write_all(&input));
		let output = child.wait_with_output().unwrap();
		// It may well stop before it read everything.
		let _ = writer.join().unwrap();
		let said = [&output.stdout[..], &output.stderr[..]].concat();
		let said = String::from_utf8_lossy(&said).replace('\r', "");
		Run { code: output.status.code().unwrap_or(-1), out: output.stdout, said }
	}

	fn feed(&self, line: &str, input: &str) -> Run {
		Self::finish(self.command(&words(line)), input.as_bytes())
	}

	/// Runs zip with the words of `line`.
	fn zip(&self, line: &str) -> Run {
		self.feed(line, "")
	}

	fn good(&self, line: &str) -> Run {
		let run = self.zip(line);
		assert_eq!(run.code, 0, "{line}: {}", run.said);
		run
	}

	fn archive(&self, name: &str) -> ZipArchive<Cursor<Vec<u8>>> {
		opened(self.read(name))
	}

	/// The names in an archive, in their order.
	fn names(&self, name: &str) -> String {
		names(&self.archive(name))
	}

	fn unpacked(&self, name: &str, entry: &str) -> String {
		let mut text = String::new();
		self.archive(name).by_name(entry).unwrap().read_to_string(&mut text).unwrap();
		text
	}

	fn files(&self) -> Vec<String> {
		let mut names: Vec<_> =
			fs::read_dir(self.dir.path()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
		names.sort();
		names
	}
}

fn words(line: &str) -> Vec<&str> {
	line.split_whitespace().collect()
}

fn opened(bytes: Vec<u8>) -> ZipArchive<Cursor<Vec<u8>>> {
	ZipArchive::new(Cursor::new(bytes)).unwrap()
}

fn names(archive: &ZipArchive<Cursor<Vec<u8>>>) -> String {
	archive.file_names().map(|name| name.unwrap().into_owned()).collect::<Vec<_>>().join(" ")
}

/// Bytes that do not get any smaller.
fn noise(count: usize) -> Vec<u8> {
	let mut state = 1u64;
	let next = || {
		state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
		state.to_be_bytes()[0]
	};
	std::iter::repeat_with(next).take(count).collect()
}

const ALL: &str = "a.txt b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c empty/ n.c";

#[test]
fn packs_what_it_is_told_to() {
	for (line, expected) in [
		("x a.txt b.txt", "a.txt b.txt"),
		("x n.c b.txt a.txt", "n.c b.txt a.txt"),
		("x a.txt a.txt", "a.txt"),
		("x dir", "dir/"),
		("-r x dir", "dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c"),
		("-r x .", ALL),
		("-r x ./dir/sub ./a.txt", "dir/sub/ dir/sub/d.c a.txt"),
		("--recurse-paths x dir/sub", "dir/sub/ dir/sub/d.c"),
		("-r --quie x dir/sub", "dir/sub/ dir/sub/d.c"),
		("-rD x dir empty", "dir/.hid dir/c.txt dir/sub/d.c"),
		("-rj x dir a.txt", ".hid c.txt d.c a.txt"),
		("-R x *.txt", "a.txt b.txt dir/c.txt"),
		("-R x *.c dir/*.txt", "dir/c.txt dir/sub/d.c n.c"),
		("-R x c.txt", "dir/c.txt"),
		("x a.txt nofile", "a.txt"),
		("x -- a.txt", "a.txt"),
	] {
		let bench = Bench::new();
		bench.good(line);
		assert_eq!(bench.names("x.zip"), expected, "{line}");
	}
}

#[test]
fn chooses_by_patterns() {
	for (line, expected) in [
		("-r x . -x *.txt", "dir/ dir/.hid dir/sub/ dir/sub/d.c empty/ n.c"),
		("-r x . -x *.txt dir/* n.c", "empty/"),
		("-r x . -x*.txt", "dir/ dir/.hid dir/sub/ dir/sub/d.c empty/ n.c"),
		("-r x -x *.txt @ dir a.txt", "dir/ dir/.hid dir/sub/ dir/sub/d.c"),
		("-r x . --exclude=*.txt --exclude dir/*", "empty/ n.c"),
		("-r x . -x dir/", "a.txt b.txt dir/.hid dir/c.txt dir/sub/ dir/sub/d.c empty/ n.c"),
		("-r x . -x dir", ALL),
		("-r x . -x ./a.txt", "b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c empty/ n.c"),
		("-r x . -x@list", "dir/ dir/.hid dir/sub/ dir/sub/d.c empty/ list n.c"),
		("-r x . -i *.txt", "a.txt b.txt dir/c.txt"),
		("-r x . -i *.txt *.c", "a.txt b.txt dir/c.txt dir/sub/d.c n.c"),
		("-r x . -i *.txt -x dir/*", "a.txt b.txt"),
		("-r x . -i@list", "a.txt b.txt dir/c.txt"),
		("-r x . -i [ab].*", "a.txt b.txt"),
		("-r x . -i ?.txt", "a.txt b.txt"),
		("-r x . -i *.TXT", ""),
		("-r x . -ic -i *.TXT", "a.txt b.txt dir/c.txt"),
		("-r x . -ws -i dir/*", "dir/ dir/.hid dir/c.txt"),
		("-r x . -ws -i dir/**", "dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c"),
		("-nw -r x . -i *.txt", ""),
	] {
		let bench = Bench::new();
		if line.contains('@') && line.contains("list") {
			bench.write("list", "*.txt\n\n");
		}
		let run = bench.zip(line);
		assert_eq!(run.code, 0, "{line}: {}", run.said);
		assert_eq!(bench.names("x.zip"), expected, "{line}");
	}
}

#[test]
fn names_the_archive_as_it_is_called() {
	for (line, archive) in [("x a.txt", "x.zip"), ("x.foo a.txt", "x.foo"), ("dir/x a.txt", "dir/x.zip"), ("./empty/x.y a.txt", "empty/x.y")] {
		let bench = Bench::new();
		bench.good(line);
		assert_eq!(bench.names(archive), "a.txt", "{line}");
	}
}

#[test]
fn changes_an_archive_that_is_there() {
	// The archive has a.txt, b.txt and dir with what is in it. Then b.txt gets
	// newer, dir/c.txt goes, and n.c is as old as the others.
	const OLD: &str = "a.txt b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c";
	for (line, code, expected, b) in [
		("x n.c", 0, "a.txt b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c n.c", "b\n"),
		("-g x n.c b.txt", 0, "a.txt b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c n.c", "new b\n"),
		("-u x a.txt b.txt n.c", 0, "a.txt b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c n.c", "new b\n"),
		("-u x a.txt", 12, OLD, "b\n"),
		("-u x", 0, OLD, "new b\n"),
		("-f x", 0, OLD, "new b\n"),
		("-f x b.txt n.c", 0, OLD, "new b\n"),
		("-f x a.txt", 12, OLD, "b\n"),
		("-FS -r x a.txt b.txt dir", 0, "a.txt b.txt dir/ dir/.hid dir/sub/ dir/sub/d.c", "new b\n"),
		("-d x a.txt dir/*", 0, "b.txt", "b\n"),
		("-d x dir", 0, "a.txt b.txt dir/.hid dir/c.txt dir/sub/ dir/sub/d.c", "b\n"),
		("-d x * -x *.txt", 0, "a.txt b.txt dir/c.txt", "b\n"),
		("-d x nofile a.txt", 0, "b.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c", "b\n"),
		("-d x nofile", 12, OLD, "b\n"),
		("-d x A.TXT", 12, OLD, "b\n"),
		("-d -ic x A.TXT dir/*", 0, "b.txt", "b\n"),
	] {
		let bench = Bench::new();
		bench.good("-r x a.txt b.txt dir");
		bench.write("b.txt", "new b\n");
		bench.touch("b.txt", 100);
		fs::remove_file(bench.path("dir/c.txt")).unwrap();
		let run = bench.zip(line);
		assert_eq!(run.code, code, "{line}: {}", run.said);
		assert_eq!(bench.names("x.zip"), expected, "{line}");
		assert_eq!(bench.unpacked("x.zip", "b.txt"), b, "{line}");
	}
}

#[test]
fn writes_to_another_archive_and_leaves_the_first() {
	for (line, expected) in [
		("x n.c --out y", "a.txt b.txt n.c"),
		("x b.txt -O y", "a.txt b.txt"),
		("-d x a.txt --out y", "b.txt"),
		("x --out y", "a.txt b.txt"),
		("-U x a* --out y", "a.txt"),
		("-DF x a.txt b.txt n.c --out y", "b.txt n.c"),
	] {
		let bench = Bench::new();
		bench.good("x a.txt b.txt");
		let before = bench.read("x.zip");
		bench.write("b.txt", "longer than it was\n");
		bench.good(line);
		assert_eq!(bench.names("y.zip"), expected, "{line}");
		assert!(bench.read("x.zip") == before, "{line}");
	}
}

#[test]
fn an_archive_without_entries_goes_away_or_stays_empty() {
	let bench = Bench::new();
	bench.good("x a.txt");
	let run = bench.good("-d x a.txt");
	assert!(run.said.contains("zip file empty"), "{}", run.said);
	assert_eq!(bench.names("x.zip"), "");
	bench.good("x b.txt");
	assert_eq!(bench.names("x.zip"), "b.txt");
}

#[test]
fn ends_with_the_code_for_what_went_wrong() {
	for (line, code, message) in [
		("x nofile", 12, "Nothing to do!"),
		("-r x nofile", 12, "zip error: Nothing to do! (try: zip -r x . -i nofile)"),
		("-d x a.txt", 12, "x.zip not found or empty"),
		("x", 12, "Nothing to do!"),
		("-T x", 12, "Nothing to do!"),
		("text.zip a.txt", 3, "Zip file structure invalid"),
		("no/such/x a.txt", 15, "Could not create output file"),
		("-b no/such x a.txt", 10, "Temporary file failure"),
		("-MM x a.txt nofile", 18, "nofile"),
		("-G x a.txt", 16, "short option 'G' not supported"),
		("--nosuch x a.txt", 16, "nosuch"),
		("--te x a.txt", 16, "te"),
		("-T- x a.txt", 16, "T"),
		("x a.txt -b", 16, "b"),
		("-r -R x a.txt", 16, "both -r and -R"),
		("-r- x a.txt", 16, "not negatable"),
		("-- x a.txt", 16, "before archive name"),
		("-", 12, "Nothing to do!"),
		("-d -u x a.txt", 16, "just one action"),
		("-U x a.txt", 16, "requires -O"),
		("-DF x a.txt", 16, "requires -O"),
		("x a.txt --out x", 16, "must be different"),
		("-FS -u x a.txt", 16, "filesync"),
		("-t 13452024 x a.txt", 16, "invalid date"),
		("-Z foo x a.txt", 16, "store, deflate"),
		("-j x a.txt dir/a.txt", 16, "cannot repeat names in zip file"),
		("-s 64k x a.txt", 19, "split"),
		("-F x --out y", 19, "repair"),
		("-FF x --out y", 19, "repair"),
		("-r x . -i@nolist", 18, "nolist"),
		("-sc x a.txt", 9, "'zip'  '-sc'  'x'  'a.txt'"),
	] {
		let bench = Bench::new();
		bench.write("text.zip", "no archive\n");
		bench.write("dir/a.txt", "another\n");
		let files = bench.files();
		let run = bench.zip(line);
		assert_eq!(run.code, code, "{line}: {}", run.said);
		assert!(run.said.contains(message), "{line}: {}", run.said);
		assert_eq!(bench.files(), files, "{line}");
	}
}

#[test]
fn does_not_harm_an_archive_when_it_fails() {
	let bench = Bench::new();
	bench.good("x a.txt");
	let before = bench.read("x.zip");
	let files = bench.files();
	for line in ["-T -TT nosuchprogram x b.txt", "-T -TT nosuchprogram -m x b.txt", "-MM x b.txt nofile", "-MM -m x b.txt nofile"] {
		let run = bench.zip(line);
		assert!([8, 18].contains(&run.code), "{line}: {} {}", run.code, run.said);
		assert!(bench.read("x.zip") == before, "{line}");
		assert_eq!(bench.files(), files, "{line}");
	}
}

#[test]
fn does_not_pack_the_archive_into_itself() {
	let bench = Bench::new();
	bench.good("-r x .");
	bench.good("-r x .");
	assert_eq!(bench.names("x.zip"), ALL);
	let archive = bench.path("x.zip");
	bench.good(&format!("-r {} .", archive.display()));
	assert_eq!(bench.names("x.zip"), ALL);
}

#[test]
fn moves_only_what_is_in_the_archive() {
	let bench = Bench::new();
	bench.good("-rm x a.txt dir nofile");
	assert_eq!(bench.files(), ["b.txt", "empty", "n.c", "x.zip"]);
	assert_eq!(bench.names("x.zip"), "a.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c");
	// Something that was left out keeps its directory.
	let bench = Bench::new();
	bench.good("-rm x dir -x *.txt");
	assert!(bench.has("dir/c.txt") && !bench.has("dir/sub"));
}

#[test]
fn reads_standard_input() {
	let bench = Bench::new();
	assert_eq!(bench.feed("x - b.txt", "piped\n").code, 0);
	assert_eq!(bench.names("x.zip"), "- b.txt");
	assert_eq!(bench.unpacked("x.zip", "-"), "piped\n");
	let names = "a.txt\n\ndir\nnofile\n";
	for (line, expected) in [
		("y1 -@", "a.txt dir/"),
		("-r -@ y2", "a.txt dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c"),
		("-q@ y3 b.txt", "a.txt dir/ b.txt"),
	] {
		let run = bench.feed(line, names);
		assert_eq!(run.code, 0, "{line}: {}", run.said);
		let archive = words(line).into_iter().find(|word| word.starts_with('y')).unwrap();
		assert_eq!(bench.names(&format!("{archive}.zip")), expected, "{line}");
	}
	assert_eq!(bench.feed("-d x -@", "b.txt\n").code, 0);
	assert_eq!(bench.names("x.zip"), "-");
}

#[test]
fn writes_to_standard_output() {
	let bench = Bench::new();
	let text = "piped\n".repeat(100);
	for (line, expected) in [("-r - dir", "dir/ dir/.hid dir/c.txt dir/sub/ dir/sub/d.c"), ("- -", "-"), ("-q -P secret - a.txt", "a.txt")] {
		let run = bench.feed(line, &text);
		assert_eq!(run.code, 0, "{line}: {}", run.said);
		let mut archive = opened(run.out);
		assert_eq!(names(&archive), expected, "{line}");
		for index in 0..archive.len() {
			let encrypted = archive.by_index_raw(index).unwrap().encrypted();
			let mut entry = if encrypted { archive.by_index_decrypt(index, b"secret") } else { archive.by_index(index) }.unwrap();
			std::io::copy(&mut entry, &mut std::io::sink()).unwrap();
		}
	}
	let run = Bench::finish(bench.command(&[]), text.as_bytes());
	let mut read = String::new();
	opened(run.out).by_name("-").unwrap().read_to_string(&mut read).unwrap();
	assert_eq!(read, text);
	// What there is to say must not get into the archive.
	for (line, code) in [("- a.txt nofile", 0), ("-u - a.txt", 16), ("-T - a.txt", 0)] {
		let run = bench.zip(line);
		assert_eq!(run.code, code, "{line}: {}", run.said);
		assert_eq!(run.out.is_empty(), code != 0, "{line}");
		assert!(run.out.is_empty() || run.out.starts_with(b"PK"), "{line}");
		assert!(run.said.contains("zip warning") || run.said.contains("zip error"), "{line}");
	}
}

#[test]
fn compresses_as_asked() {
	use CompressionMethod::{Bzip2, Deflated, Stored};
	for (line, expected) in [
		("x", [Deflated, Stored, Stored, Stored]),
		("-0 x", [Stored; 4]),
		("-Z store x", [Stored; 4]),
		("-Z bzip2 x", [Bzip2, Stored, Stored, Stored]),
		("-Zd x", [Deflated, Stored, Stored, Stored]),
		("-n .txt x", [Stored, Stored, Stored, Deflated]),
		("-n : x", [Deflated, Stored, Stored, Deflated]),
		("-9 x", [Deflated, Stored, Stored, Deflated]),
	] {
		let bench = Bench::new();
		bench.write("noise", noise(500_000));
		bench.write("text.ZIP", "x".repeat(1000));
		bench.good(&format!("{line} a.txt b.txt noise text.ZIP"));
		let mut archive = bench.archive("x.zip");
		let methods: Vec<_> = (0..4).map(|index| archive.by_index_raw(index).unwrap().compression()).collect();
		assert_eq!(methods, expected, "{line}");
		let mut read = Vec::new();
		archive.by_name("noise").unwrap().read_to_end(&mut read).unwrap();
		assert!(read == noise(500_000), "{line}");
	}
	let sizes = [1, 9].map(|level| {
		let bench = Bench::new();
		bench.write("text", (0..50_000_u32).map(|number| format!("{}\n", number * 7919 % 9973)).collect::<String>());
		bench.good(&format!("-{level} x text"));
		bench.read("x.zip").len()
	});
	assert!(sizes[0] > sizes[1], "{sizes:?}");
}

#[test]
fn encrypts_with_a_password() {
	let bench = Bench::new();
	bench.good("-r -P secret x a.txt dir empty");
	let mut archive = bench.archive("x.zip");
	assert!(archive.by_name("a.txt").is_err());
	for (name, text) in [("a.txt", "hello zip\n".repeat(50)), ("dir/sub/d.c", "d\n".to_owned())] {
		let mut read = String::new();
		archive.by_name_decrypt(name, b"secret").unwrap().read_to_string(&mut read).unwrap();
		assert_eq!(read, text, "{name}");
	}
	assert!(!archive.by_name("dir/").unwrap().encrypted());
	bench.good("-T -P secret x b.txt");
	let run = bench.zip("-T x");
	assert_eq!(run.code, 8, "{}", run.said);
	for (args, message) in [(&["-P", "", "x", "a.txt"][..], "zero length password"), (&["-e", "x", "a.txt"], "stderr is not a tty")] {
		let run = Bench::finish(bench.command(args), b"");
		assert_eq!(run.code, 16, "{args:?}");
		assert!(run.said.contains(message), "{args:?}: {}", run.said);
	}
}

#[test]
fn keeps_times_and_drops_what_is_extra() {
	use zip::extra_fields::ExtraField;
	let bench = Bench::new();
	bench.good("x a.txt");
	bench.good("-X y a.txt");
	let time = |name: &str| {
		let mut archive = bench.archive(name);
		let entry = archive.by_name("a.txt").unwrap();
		let exact = entry.extra_data_fields().find_map(|field| match field {
			ExtraField::ExtendedTimestamp(times) => times.mod_time(),
			_ => None,
		});
		let time = entry.last_modified().unwrap();
		(exact.map(i64::from), (time.year(), time.month(), time.day()))
	};
	assert_eq!(time("x.zip"), (Some(then()), (2024, 1, 2)));
	assert_eq!(time("y.zip"), (None, (2024, 1, 2)));

	for (line, expected) in [
		("-t 2024-01-03 x", "b.txt"),
		("-t 01032024 x", "b.txt"),
		("-tt 2024-01-03 x", "a.txt n.c"),
		("-t 2024-01-02 -tt=2024-02-01 x", "a.txt b.txt n.c"),
		("-t2024-01-01 -tt2024-01-02 x", ""),
	] {
		let bench = Bench::new();
		bench.touch("b.txt", 3);
		let run = bench.zip(&format!("{line} a.txt b.txt n.c"));
		assert_eq!(run.code, if expected.is_empty() { 12 } else { 0 }, "{line}: {}", run.said);
		if !expected.is_empty() {
			assert_eq!(bench.names("x.zip"), expected, "{line}");
		}
	}

	bench.touch("b.txt", 3);
	bench.good("-o x a.txt b.txt");
	let metadata = fs::metadata(bench.path("x.zip")).unwrap();
	assert_eq!(FileTime::from_last_modification_time(&metadata).unix_seconds(), then() + 3 * DAY);
}

#[test]
fn writes_comments() {
	let bench = Bench::new();
	for (line, input, expected) in [
		("-z x a.txt", "one\ntwo\n.\nthree\n", "one\r\ntwo"),
		("x b.txt", "", "one\r\ntwo"),
		("-z x", "later\n", "later"),
		("-z x", "", ""),
		("-cz x a.txt b.txt", "for a\nfor b\nfor all\n", "for all"),
		("-c x a.txt b.txt", "new a\n", "for all"),
	] {
		assert_eq!(bench.feed(line, input).code, 0, "{line}");
		assert_eq!(String::from_utf8_lossy(bench.archive("x.zip").comment()), expected, "{line}");
	}
	let mut archive = bench.archive("x.zip");
	assert_eq!(archive.by_name("a.txt").unwrap().comment(), "new a");
	assert_eq!(archive.by_name("b.txt").unwrap().comment(), "for b");
}

#[test]
fn converts_line_ends_of_text() {
	let bench = Bench::new();
	bench.write("lf", "a\nb\n");
	bench.write("crlf", "a\r\nb\r\n");
	bench.write("binary", b"a\n\0\x01\x02b\r\n");
	for (option, lf, crlf) in [("-l", "a\r\nb\r\n", "a\r\nb\r\n"), ("-ll", "a\nb\n", "a\nb\n")] {
		let run = bench.good(&format!("{option} x lf crlf binary"));
		assert!(run.said.contains(&format!("has binary so {option} ignored")), "{}", run.said);
		assert_eq!(bench.unpacked("x.zip", "lf"), lf, "{option}");
		assert_eq!(bench.unpacked("x.zip", "crlf"), crlf, "{option}");
		assert_eq!(bench.unpacked("x.zip", "binary"), "a\n\0\x01\x02b\r\n", "{option}");
	}
}

#[test]
fn tests_the_archive_before_it_takes_its_place() {
	let bench = Bench::new();
	bench.write("noise", noise(3000));
	assert!(bench.good("-0 -T x noise").said.contains("test of x.zip OK"));
	assert!(bench.good("-T x").said.contains("test of x.zip OK"));
	if cfg!(unix) {
		let run = Bench::finish(bench.command(&["-T", "-TT", "test -s {} && echo tested", "x", "a.txt"]), b"");
		assert!(run.code == 0 && run.said.contains("tested"), "{}", run.said);
	}
	let mut bytes = bench.read("x.zip");
	bytes[500] ^= 1;
	bench.write("x.zip", bytes);
	let run = bench.zip("-T x");
	assert!(run.code == 8 && run.said.contains("noise"), "{}", run.said);
}

#[test]
fn keeps_or_drops_a_program_before_the_archive() {
	let bench = Bench::new();
	bench.good("x a.txt");
	let archive = [b"#! a program\n".to_vec(), bench.read("x.zip")].concat();
	for (line, prefix, expected) in [
		("-A sfx.exe", &b"#! a program\n"[..], "a.txt"),
		("sfx.exe b.txt", b"#! a program\n", "a.txt b.txt"),
		("-J sfx.exe", b"PK", "a.txt"),
	] {
		bench.write("sfx.exe", &archive);
		bench.good(line);
		assert!(bench.read("sfx.exe").starts_with(prefix), "{line}");
		assert_eq!(bench.names("sfx.exe"), expected, "{line}");
	}
}

#[test]
fn tells_what_it_does() {
	for (line, expected) in [
		("x a.txt b.txt", "  adding: a.txt (deflated 97%)\n  adding: b.txt (stored 0%)\n"),
		("-q x a.txt b.txt", ""),
		("-qq x a.txt nofile", ""),
		("x b.txt nofile", "\tzip warning: name not matched: nofile\n  adding: b.txt (stored 0%)\n"),
		("-db -dc -du x b.txt n.c", "  0/  2 [   0/   9] adding: b.txt (2) (stored 0%)\n  1/  1 [   2/   7] adding: n.c (7) (stored 0%)\n"),
		("-v x b.txt", "  adding: b.txt\t(in=2) (out=2) (stored 0%)\ntotal bytes=2, compressed=2 -> 0% savings\n"),
		("-sf x a.txt b.txt", "zip info: "),
	] {
		let bench = Bench::new();
		let run = bench.good(line);
		if line.starts_with("-sf") {
			assert_eq!(run.said, "Would Add/Update:\n  a.txt\n  b.txt\nTotal 2 entries (502 bytes)\n");
			assert!(!bench.has("x.zip"));
		} else {
			assert_eq!(run.said.replace("]   adding", "] adding").replace("  2   adding", "  2 adding"), expected, "{line}");
		}
	}
	let bench = Bench::new();
	bench.good("x a.txt b.txt");
	assert_eq!(bench.good("-d x a.txt").said, "deleting: a.txt\n");
	assert_eq!(bench.good("x b.txt").said, "updating: b.txt (stored 0%)\n");
	assert_eq!(bench.good("-sf x").said, "Archive contains:\n  b.txt\nTotal 1 entries (2 bytes)\n");
}

#[test]
fn writes_a_log() {
	let bench = Bench::new();
	bench.good("-lf log x a.txt nofile");
	let log = String::from_utf8(bench.read("log.log")).unwrap();
	assert!(log.contains("name not matched: nofile") && !log.contains("adding"), "{log}");
	bench.good("-la -li -lf log.log x b.txt");
	let log = String::from_utf8(bench.read("log.log")).unwrap();
	assert!(log.contains("nofile") && log.contains("adding: b.txt"), "{log}");
}

#[test]
fn takes_options_from_the_environment() {
	for (name, options, line, expected) in [
		("ZIPOPT", "-r", "x dir/sub", "dir/sub/ dir/sub/d.c"),
		("ZIP", "-rD", "x dir/sub", "dir/sub/d.c"),
		("ZIPOPT", "-D -x \"*.c\" @", "-r x dir", "dir/.hid dir/c.txt"),
	] {
		let bench = Bench::new();
		let mut command = bench.command(&words(line));
		command.env(name, options);
		assert_eq!(Bench::finish(command, b"").code, 0, "{name}={options}");
		assert_eq!(bench.names("x.zip"), expected, "{name}={options}");
	}
}

#[test]
fn makes_names_for_dos() {
	let bench = Bench::new();
	bench.write("Long name.with.dots", "x");
	assert_eq!(Bench::finish(bench.command(&["-k", "x", "a.txt", "Long name.with.dots"]), b"").code, 0);
	assert_eq!(bench.names("x.zip"), "A.TXT LONGNAME.WIT");
}

#[test]
fn takes_names_of_all_languages() {
	let bench = Bench::new();
	for name in ["é.txt", "中文.txt"] {
		bench.write(name, name);
	}
	bench.good("x é.txt 中文.txt");
	assert_eq!(bench.names("x.zip"), "é.txt 中文.txt");
	bench.good("-d x 中*");
	assert_eq!(bench.names("x.zip"), "é.txt");
}

#[test]
fn takes_many_and_large_files() {
	let bench = Bench::new();
	fs::create_dir(bench.path("many")).unwrap();
	for number in 0..3000 {
		fs::write(bench.path(&format!("many/{number}")), number.to_string()).unwrap();
	}
	// Longer than what is held in memory, and not getting smaller, so it is written twice.
	let large = noise(3_000_000);
	bench.write("many/large", &large);
	bench.good("-qr x many");
	bench.good("-T x a.txt");
	let mut archive = bench.archive("x.zip");
	assert_eq!(archive.len(), 3003);
	let mut read = Vec::new();
	archive.by_name("many/large").unwrap().read_to_end(&mut read).unwrap();
	assert!(read == large);
	assert_eq!(bench.unpacked("x.zip", "many/2999"), "2999");
}

#[test]
fn a_second_name_of_the_archive_still_leads_to_it() {
	let bench = Bench::new();
	bench.good("x a.txt");
	fs::hard_link(bench.path("x.zip"), bench.path("other.zip")).unwrap();
	bench.good("-r x dir");
	bench.good("-d x dir/*");
	assert_eq!(bench.names("other.zip"), "a.txt");
}

#[test]
fn explains_itself() {
	let bench = Bench::new();
	for (line, expected) in [("-h", "Usage"), ("-h2", "Usage"), ("-L", "License"), ("-v", "deflate"), ("--version", "deflate"), ("-so", "recurse-paths")] {
		assert!(bench.good(line).said.contains(expected), "{line}");
	}
}

#[cfg(unix)]
mod unix {
	use std::os::unix::fs::{PermissionsExt, symlink};

	use super::*;

	#[test]
	fn keeps_links_and_permissions() {
		let bench = Bench::new();
		symlink("nowhere", bench.path("broken")).unwrap();
		symlink("a.txt", bench.path("link")).unwrap();
		fs::set_permissions(bench.path("b.txt"), fs::Permissions::from_mode(0o751)).unwrap();
		bench.good("x link broken b.txt");
		assert_eq!(bench.names("x.zip"), "link b.txt");
		assert_eq!(bench.unpacked("x.zip", "link"), "hello zip\n".repeat(50));
		bench.good("-y y link broken b.txt");
		assert_eq!(bench.unpacked("y.zip", "broken"), "nowhere");
		let modes = ["link", "broken", "b.txt"].map(|name| bench.archive("y.zip").by_name(name).unwrap().unix_mode());
		// A link has every permission on Linux, and what the umask leaves on macOS.
		let link = |name: &str| Some(fs::symlink_metadata(bench.path(name)).unwrap().permissions().mode());
		assert_eq!(modes, [link("link"), link("broken"), Some(0o100_751)]);
	}

	#[test]
	fn an_archive_keeps_its_place_and_permissions() {
		let bench = Bench::new();
		bench.good("dir/x a.txt");
		fs::set_permissions(bench.path("dir/x.zip"), fs::Permissions::from_mode(0o600)).unwrap();
		symlink("dir/x.zip", bench.path("x.zip")).unwrap();
		bench.good("x b.txt");
		assert!(bench.path("x.zip").is_symlink());
		assert_eq!(bench.names("dir/x.zip"), "a.txt b.txt");
		assert_eq!(fs::metadata(bench.path("dir/x.zip")).unwrap().permissions().mode() & 0o777, 0o600);
	}

	#[test]
	fn the_path_of_the_archive_is_one_word_to_the_shell() {
		let bench = Bench::new();
		fs::create_dir(bench.path("it's $(here)")).unwrap();
		let run = Bench::finish(bench.command(&["-T", "-TT", "test -s", "it's $(here)/x", "a.txt"]), b"");
		assert_eq!(run.code, 0, "{}", run.said);
	}
}

#[cfg(target_os = "linux")]
#[test]
fn does_not_delete_what_it_could_not_read() {
	let bench = Bench::new();
	std::os::unix::fs::symlink("/proc/self/mem", bench.path("bad")).unwrap();
	let run = bench.zip("-m x a.txt bad");
	assert_eq!(run.code, 18, "{}", run.said);
	assert!(bench.path("bad").is_symlink() && !bench.has("a.txt"));
	assert_eq!(bench.names("x.zip"), "a.txt");
}

#[cfg(windows)]
#[test]
fn works_with_the_archive_bit() {
	use std::os::windows::fs::MetadataExt;
	let bench = Bench::new();
	let is_set = |name: &str| fs::metadata(bench.path(name)).unwrap().file_attributes() & 0x20 != 0;
	bench.good("-AC x a.txt");
	assert!(!is_set("a.txt") && is_set("b.txt"));
	bench.good("-AS y a.txt b.txt");
	assert_eq!(bench.names("y.zip"), "b.txt");
}

/// An archive another program has open for reading is not replaced halfway.
#[cfg(windows)]
#[test]
fn an_archive_in_use_stays_whole() {
	use std::os::windows::fs::OpenOptionsExt;
	let bench = Bench::new();
	bench.good("x a.txt");
	let before = bench.read("x.zip");
	let files = bench.files();
	let held: File = OpenOptions::new().read(true).share_mode(1).open(bench.path("x.zip")).unwrap();
	assert_eq!(bench.zip("-m x b.txt").code, 15);
	drop(held);
	assert!(bench.read("x.zip") == before);
	assert_eq!(bench.files(), files);
}
