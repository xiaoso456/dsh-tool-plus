//! `unzip` and `zipinfo` as scripts use them, through the compiled binary. What is
//! expected here was taken from UnZip 6.00 as Ubuntu has it. Where it differs on
//! purpose is written down in `docs/shell-commands/unzip.md`.

mod common;

use std::{collections::BTreeMap, fs, path::Path};

use common::{Bench, Run};

/// 2024-05-06 07:08:10, as archives have it.
const TIME: u32 = 0x58a6_3905;
const REGULAR: u32 = 0o100_644;

/// Something stored in an archive.
#[derive(Clone, Copy)]
struct Entry {
	name: &'static str,
	data: &'static [u8],
	mode: u32,
	crc: Option<u32>,
	/// Where the directory says that it is, unless it is right.
	offset: Option<u32>,
	/// When it was changed, in seconds.
	modified: Option<u32>,
}

const fn file(name: &'static str, data: &'static [u8]) -> Entry {
	Entry { name, data, mode: REGULAR, crc: None, offset: None, modified: None }
}

#[cfg(unix)]
const fn link(name: &'static str, target: &'static str) -> Entry {
	Entry { mode: 0o120_777, ..file(name, target.as_bytes()) }
}

fn put(archive: &mut Vec<u8>, numbers: &[(u32, usize)]) {
	for (number, length) in numbers {
		archive.extend(&number.to_le_bytes()[..*length]);
	}
}

fn build(entries: &[Entry], comment: &str) -> Vec<u8> {
	let (mut archive, mut directory) = (Vec::new(), Vec::new());
	for entry in entries {
		let short = |length: usize| (u32::try_from(length).unwrap(), 2);
		let extra = entry.modified.map(|time| [&b"UT\x05\0\x01"[..], &time.to_le_bytes()].concat()).unwrap_or_default();
		let size = (u32::try_from(entry.data.len()).unwrap(), 4);
		let crc = entry.crc.unwrap_or_else(|| crc32fast::hash(entry.data));
		let offset = entry.offset.unwrap_or_else(|| u32::try_from(archive.len()).unwrap());
		// Flag 11 says that the name is UTF-8.
		let shared =
			[(20, 2), (1 << 11, 2), (0, 2), (TIME, 4), (crc, 4), size, size, short(entry.name.len()), short(extra.len())];
		archive.extend(b"PK\x03\x04");
		put(&mut archive, &shared);
		archive.extend([entry.name.as_bytes(), &extra, entry.data].concat());
		directory.extend(b"PK\x01\x02");
		put(&mut directory, &[(3 << 8 | 30, 2)]);
		put(&mut directory, &shared);
		put(&mut directory, &[(0, 2), (0, 2), (0, 2), (entry.mode << 16, 4), (offset, 4)]);
		directory.extend([entry.name.as_bytes(), &extra].concat());
	}
	let [start, size, length] = [archive.len(), directory.len(), comment.len()].map(|n| u32::try_from(n).unwrap());
	let count = (u32::try_from(entries.len()).unwrap(), 2);
	archive.extend(directory);
	archive.extend(b"PK\x05\x06");
	put(&mut archive, &[(0, 4), count, count, (size, 4), (start, 4), (length, 2)]);
	archive.extend(comment.as_bytes());
	archive
}

const TREE: [Entry; 7] = [
	file("a.txt", b"one\ntwo\n"),
	Entry { mode: 0o40_755, ..file("d/", b"") },
	file("d/b.c", b"int b;\n"),
	file("d/e/c.txt", b"deep\n"),
	file("d/e/B.C", b"loud\n"),
	file("[x].txt", b"brackets\n"),
	file("\u{4f60}\u{597d}.txt", b"hello\n"),
];

fn bench(archives: &[(&str, Vec<u8>)]) -> Bench {
	let files: Vec<_> = archives.iter().map(|(name, data)| (*name, &data[..])).collect();
	Bench::new(&files, &[("TZ", "UTC0")])
}

fn unzip(bench: &Bench, line: &str, answers: &str) -> Run {
	bench.run("unzip", &line.split_whitespace().collect::<Vec<_>>(), answers.as_bytes())
}

/// The files below a directory with what is in them. Archives are left out.
fn files(directory: &Path) -> BTreeMap<String, String> {
	let mut found = BTreeMap::new();
	let mut open = vec![directory.to_owned()];
	while let Some(next) = open.pop() {
		for entry in fs::read_dir(next).unwrap() {
			let path = entry.unwrap().path();
			let name = path.strip_prefix(directory).unwrap().to_str().unwrap().replace('\\', "/");
			if path.is_dir() && !path.is_symlink() {
				open.push(path);
			} else if !name.ends_with(".zip") {
				found.insert(name, fs::read_to_string(&path).unwrap_or_default());
			}
		}
	}
	found
}

fn names(directory: &Path) -> String {
	files(directory).into_keys().collect::<Vec<_>>().join(" ")
}

#[test]
fn unpacks_what_it_is_told_to() {
	let archive = build(&TREE, "");
	let all = "[x].txt a.txt d/b.c d/e/B.C d/e/c.txt \u{4f60}\u{597d}.txt";
	for (line, code, expected) in [
		("x", 0, all),
		("x.zip", 0, all),
		("x.zip a.txt", 0, "a.txt"),
		("x.zip a.txt nothing", 11, "a.txt"),
		("x.zip nothing", 11, ""),
		("x.zip d/*", 0, "d/b.c d/e/B.C d/e/c.txt"),
		("-W x.zip d/*", 0, "d/b.c"),
		("-W x.zip **.txt -x d/**", 0, "[x].txt a.txt \u{4f60}\u{597d}.txt"),
		("x.zip *.c", 0, "d/b.c"),
		("-C x.zip *.c", 0, "d/b.c d/e/B.C"),
		("x.zip [ab].txt", 0, "a.txt"),
		("x.zip \\[x].txt", 0, "[x].txt"),
		("x.zip ??.txt", 0, "\u{4f60}\u{597d}.txt"),
		("x.zip -x d/* *.txt", 11, ""),
		("x.zip d/* -x *.C", 0, "d/b.c d/e/c.txt"),
		("-j x.zip d/*", 0, "B.C b.c c.txt"),
		("-LL x.zip d/e/b.c", 0, "d/e/b.c"),
		("x.zip a.txt -d out", 0, "out/a.txt"),
		("-d out x.zip a.txt", 0, "out/a.txt"),
		("-dout x.zip a.txt", 0, "out/a.txt"),
		("-qq -o x.zip a.txt", 0, "a.txt"),
		("-- x.zip a.txt", 0, "a.txt"),
	] {
		// Systems that ignore case have no place for both.
		if line == "-j x.zip d/*" && !cfg!(target_os = "linux") {
			continue;
		}
		let bench = bench(&[("x.zip", archive.clone())]);
		let run = unzip(&bench, line, "");
		assert_eq!((run.code, names(bench.dir.path()).as_str()), (code, expected), "{line}: {}{}", run.out, run.err);
	}
}

#[test]
fn says_what_it_does() {
	let bench = bench(&[("x.zip", build(&TREE[..3], "a comment"))]);
	for (line, expected) in [
		(
			"-l x",
			"Archive:  x.zip\na comment\n  Length      Date    Time    Name\n---------  ---------- -----   ----\n        8  \
			 2024-05-06 07:08   a.txt\n        0  2024-05-06 07:08   d/\n        7  2024-05-06 07:08   d/b.c\n---------  \
			 \x20                  -------\n       15                     3 files\n",
		),
		(
			"-v x a.txt",
			"Archive:  x.zip\na comment\n Length   Method    Size  Cmpr    Date    Time   CRC-32   Name\n--------  ------  \
			 ------- ---- ---------- ----- --------  ----\n       8  Stored        8   0% 2024-05-06 07:08 12ba0be6  a.txt\n\
			 --------          -------  ---                            -------\n       8                8   0%               \
			 \x20            1 file\n",
		),
		("-lqq x a.txt", "        8  2024-05-06 07:08   a.txt\n"),
		("-z x", "Archive:  x.zip\na comment\n"),
		("-Z1 x", "a.txt\nd/\nd/b.c\n"),
		(
			"-Z x",
			"Archive:  x.zip\nZip file size: 298 bytes, number of entries: 3\n-rw-r--r--  3.0 unx        8 b- stor 24-May-06 \
			 07:08 a.txt\ndrwxr-xr-x  3.0 unx        0 b- stor 24-May-06 07:08 d/\n-rw-r--r--  3.0 unx        7 b- stor \
			 24-May-06 07:08 d/b.c\n3 files, 15 bytes uncompressed, 15 bytes compressed:  0.0%\n",
		),
		("-p x", "one\ntwo\nint b;\n"),
		("-c x a.txt", "Archive:  x.zip\na comment\n extracting: a.txt                   \none\ntwo\n\n"),
		(
			"-t x",
			"Archive:  x.zip\na comment\n    testing: a.txt                    OK\n    testing: d/                       OK\n    \
			 testing: d/b.c                    OK\nNo errors detected in compressed data of x.zip.\n",
		),
		("-tq x", "No errors detected in compressed data of x.zip.\n"),
		("-tqq x", ""),
		(
			"x",
			"Archive:  x.zip\na comment\n extracting: a.txt                   \n   creating: d/\n extracting: d/b.c           \
			 \x20       \n",
		),
	] {
		assert_eq!(unzip(&bench, line, "").output(), expected, "{line}");
	}
	assert_eq!(bench.run("zipinfo", &["-1", "x", "-x", "d/*"], b"").output(), "a.txt\n");
}

#[test]
fn existing_files_are_only_replaced_on_demand() {
	let (new, old) = (Some(2_000_000_000), Some(1_000_000_000));
	let archive = build(
		&[
			Entry { modified: new, ..file("newer", b"from archive") },
			Entry { modified: old, ..file("older", b"from archive") },
			file("other", b"from archive"),
		],
		"",
	);
	for (line, answers, code, newer, older, others) in [
		("-o x", "", 0, "from archive", "from archive", "other"),
		("-n x", "", 0, "mine", "mine", "other"),
		("-u -o x", "", 0, "from archive", "mine", "other"),
		("-f -o x", "", 0, "from archive", "mine", ""),
		("-B x", "", 0, "from archive", "from archive", "newer~ older~ other"),
		("x", "y\nn\n", 0, "from archive", "mine", "other"),
		("x", "A\n", 0, "from archive", "from archive", "other"),
		("x", "N\n", 0, "mine", "mine", "other"),
		("x", "what\ny\nN\n", 0, "from archive", "mine", "other"),
		("x", "r\nfirst\nr\nd/second\n", 0, "mine", "mine", "d/second first other"),
		("x", "", 1, "mine", "mine", "other"),
	] {
		let bench = bench(&[("x.zip", archive.clone()), ("newer", b"mine".into()), ("older", b"mine".into())]);
		let run = unzip(&bench, line, answers);
		let mut found = files(bench.dir.path());
		let texts = [found.remove("newer").unwrap(), found.remove("older").unwrap()];
		let context = format!("{line} {answers:?}: {}{}", run.out, run.err);
		assert_eq!((run.code, [texts[0].as_str(), &texts[1]]), (code, [newer, older]), "{context}");
		assert_eq!(found.into_keys().collect::<Vec<_>>().join(" "), others, "{context}");
	}
}

#[test]
fn nothing_gets_out_of_the_directory() {
	let archive = build(
		&[
			file("../up", b""),
			file("d/../../../far", b""),
			file("/tmp/dsh-unzip-absolute", b""),
			file("./here", b""),
			file("d/..", b""),
		],
		"",
	);
	let bench = bench(&[("x.zip", archive)]);
	assert_eq!(unzip(&bench, "x -d out/", "").code, 1);
	assert_eq!(names(bench.dir.path()), "out/d/__ out/d/far out/here out/tmp/dsh-unzip-absolute out/up");
	assert!(!Path::new("/tmp/dsh-unzip-absolute").exists());
	// Unless the user wants it.
	assert_eq!(unzip(&bench, "-: x ../up -d out", "").code, 0);
	assert!(bench.dir.path().join("up").exists());
}

#[test]
fn passwords_open_what_zip_locked() {
	let bench = bench(&[]);
	fs::write(bench.dir.path().join("secret"), "a secret\n").unwrap();
	bench.run("zip", &["-P", "pw", "x", "secret"], b"").output();
	fs::remove_file(bench.dir.path().join("secret")).unwrap();
	for (line, code, expected) in [("x", 5, ""), ("-P no x", 82, ""), ("-t -P pw x", 0, ""), ("-P pw x", 0, "a secret\n")] {
		assert_eq!(unzip(&bench, line, "").code, code, "{line}");
		let found = files(bench.dir.path()).remove("secret").unwrap_or_default();
		assert_eq!(found, expected, "{line}");
	}
	assert_eq!(unzip(&bench, "-P pw -p x", "").output(), "a secret\n");
}

#[test]
fn damage_is_told_and_the_rest_is_saved() {
	let good = build(&TREE[..1], "");
	let bad_sum = Entry { crc: Some(1), ..file("bad", b"bad") };
	let nowhere = Entry { offset: Some(99_999), ..file("lost", b"lost") };
	let same = Entry { offset: Some(0), ..file("a.txt", TREE[0].data) };
	for (archive, line, code, expected, message) in [
		(build(&[bad_sum, TREE[0]], ""), "x", 2, "a.txt bad", "bad CRC"),
		(build(&[TREE[0], nowhere, TREE[2]], ""), "x", 3, "a.txt d/b.c", "bad zipfile offset"),
		(build(&[TREE[0], same], ""), "x", 12, "a.txt", "possible zip bomb"),
		([b"#!/bin/sh\n", &good[..]].concat(), "x", 1, "a.txt", "10 extra bytes"),
		(good[4..].to_vec(), "x", 3, "", "missing 4 bytes"),
		(good[..60].to_vec(), "x", 9, "", "signature not found"),
		(b"no archive".to_vec(), "x", 9, "", "signature not found"),
		(build(&[], ""), "x", 1, "", "zipfile is empty"),
		(good.clone(), "y", 9, "", "cannot find or open"),
		(good.clone(), "", 0, "", ""),
		(good.clone(), "-Y x", 10, "", ""),
		(good.clone(), "-fn x", 10, "", ""),
		(good.clone(), "x -d", 10, "", "must specify directory"),
	] {
		let bench = bench(&[("x.zip", archive)]);
		let run = unzip(&bench, line, "");
		let context = format!("{line} {message}: {}{}", run.out, run.err);
		assert_eq!((run.code, names(bench.dir.path()).as_str()), (code, expected), "{context}");
		assert!(run.err.contains(message), "{context}");
	}
}

#[test]
fn takes_several_archives() {
	let archives = [("1.zip", build(&TREE[..1], "")), ("2.zip", build(&TREE[2..3], "")), ("3.zip", b"none".to_vec())];
	let bench = bench(&archives);
	let run = unzip(&bench, "-q [12].zip", "");
	assert_eq!((run.code, names(bench.dir.path()).as_str()), (0, "a.txt d/b.c"), "{}", run.err);
	assert!(run.err.contains("2 archives were successfully processed."), "{}", run.err);
	assert_eq!(unzip(&bench, "-tq *.zip", "").code, 9);
}

#[test]
fn text_files_are_converted_on_demand() {
	let bench = bench(&[("x.zip", build(&[file("dos", b"one\r\ntwo\r\n")], ""))]);
	assert_eq!(unzip(&bench, "-p x", "").output(), "one\r\ntwo\r\n");
	assert_eq!(unzip(&bench, "-aap x", "").output(), "one\ntwo\n");
}

/// Shrunk and imploded data, as only programs from the time of DOS write it.
#[test]
fn old_methods_are_understood() {
	let bench = bench(&[("x.zip", include_bytes!("samples/old-methods.zip").to_vec())]);
	let text = "the old methods: again and again and again, over and over\n".repeat(6);
	for name in ["shrunk", "imploded", "bzip2"] {
		assert_eq!(unzip(&bench, &format!("-p x {name}"), "").output(), text, "{name}");
	}
	assert_eq!(unzip(&bench, "-tq x", "").code, 0);
}

#[test]
fn names_of_old_archives_are_read_as_asked() {
	let mut archive = build(&[file("AAAA", b"")], "");
	// 汉字 in GBK, without the flag for UTF-8.
	for at in 0..archive.len() - 4 {
		if &archive[at..at + 4] == b"AAAA" {
			archive[at..at + 4].copy_from_slice(b"\xba\xba\xd7\xd6");
		}
	}
	archive[7] = 0;
	let flags = archive.windows(4).position(|part| part == b"PK\x01\x02").unwrap() + 9;
	archive[flags] = 0;
	let bench = bench(&[("x.zip", archive)]);
	assert_eq!(unzip(&bench, "-O gbk -Z1 x", "").code, 10);
	assert_eq!(bench.run("zipinfo", &["-O", "gbk", "-1", "x"], b"").output(), "\u{6c49}\u{5b57}\n");
	assert_eq!(unzip(&bench, "-qO gbk x", "").code, 0);
	assert_eq!(names(bench.dir.path()), "\u{6c49}\u{5b57}");
}

#[cfg(unix)]
mod on_unix {
	use std::os::unix::fs::{MetadataExt, PermissionsExt};

	use super::*;

	#[test]
	fn files_get_their_permissions_and_times() {
		let time = 1_000_000_000;
		let script = Entry { mode: 0o104_755, modified: Some(time), ..file("run", b"") };
		let bench = bench(&[("x.zip", build(&[script], ""))]);
		let look = || fs::metadata(bench.dir.path().join("run")).unwrap();
		unzip(&bench, "-q x", "").output();
		assert_eq!((look().mode() & 0o7777, look().mtime()), (0o755, time.into()));
		unzip(&bench, "-qoK x", "").output();
		assert_eq!(look().permissions().mode() & 0o7777, 0o4755);
		unzip(&bench, "-qoDD x", "").output();
		assert!(look().mtime() > time.into());
	}

	#[test]
	fn links_are_made_but_not_followed() {
		let entries = [link("l", "a.txt"), link("out", ".."), TREE[0], file("out/escaped", b"")];
		let bench = bench(&[("x.zip", build(&entries, ""))]);
		fs::create_dir(bench.dir.path().join("in")).unwrap();
		let run = unzip(&bench, "x -d in", "");
		assert_eq!(run.code, 2, "{}", run.err);
		let path = bench.dir.path().join("in/l");
		assert_eq!(fs::read_link(path).unwrap(), Path::new("a.txt"));
		assert!(!bench.dir.path().join("escaped").exists());
	}

	#[test]
	fn reads_an_archive_from_a_pipe() {
		let bench = bench(&[]);
		let run = bench.run("unzip", &["-p", "/dev/stdin", "a.txt"], &build(&TREE, ""));
		assert_eq!(run.output(), "one\ntwo\n");
	}
}

#[cfg(windows)]
#[test]
fn windows_gets_names_that_it_can_have() {
	let entries = [
		file("a:b?.txt", b"stream"),
		file("nul", b"device"),
		file("end.", b"dot"),
		file("back\\slash", b""),
		file("..\\up", b""),
		file("C:/drive", b""),
	];
	let bench = bench(&[("x.zip", build(&entries, ""))]);
	assert_eq!(unzip(&bench, "x -d out", "").code, 0);
	assert_eq!(names(bench.dir.path()), "out/.._up out/C_/drive out/_nul out/a_b_.txt out/back_slash out/end_");
}

#[cfg(windows)]
#[test]
fn read_only_files_are_replaced_on_demand() {
	let bench = bench(&[("x.zip", build(&TREE[..1], "")), ("a.txt", b"mine".to_vec())]);
	let path = bench.dir.path().join("a.txt");
	let mut permissions = fs::metadata(&path).unwrap().permissions();
	permissions.set_readonly(true);
	fs::set_permissions(&path, permissions).unwrap();
	unzip(&bench, "-qo x", "").output();
	assert_eq!(fs::read_to_string(&path).unwrap(), "one\ntwo\n");
}
