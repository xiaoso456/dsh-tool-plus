//! `xxd` is the official one, so this only checks that it was built well: that it
//! works the same on all systems, and Windows above all. What is expected was taken
//! from xxd 2026-06-16.

mod common;

use std::{
	fs::{self, File},
	io::{Seek, SeekFrom, Write},
	process::{Command, Stdio},
};

use common::Bench;

const DATA: &[u8] = b"line one\r\nline \x1atwo\n\0\xff";

fn bench() -> Bench {
	Bench::new(&[("data", DATA), ("\u{6587}\u{4ef6}", b"zh\n"), ("9-a.b", b"hi\n")], &[])
}

#[test]
fn dumps_in_all_forms() {
	for (args, expected) in [
		(
			&["data"][..],
			"00000000: 6c69 6e65 206f 6e65 0d0a 6c69 6e65 201a  line one..line .\n00000010: 7477 6f0a 00ff                           two...\n",
		),
		(&["-p", "data"], "6c696e65206f6e650d0a6c696e65201a74776f0a00ff\n"),
		(&["-l", "4", "-s", "5", "-c", "4", "data"], "00000005: 6f6e 650d  one.\n"),
		(&["-s", "-2", "-g", "1", "-c", "4", "data"], "00000014: 00 ff        ..\n"),
		(&["-b", "-l", "2", "data"], "00000000: 01101100 01101001                                      li\n"),
		(&["-e", "-l", "8", "data"], "00000000: 656e696c 656e6f20                    line one\n"),
		(&["-u", "-l", "2", "-s", "20", "-o", "0x100", "data"], "00000114: 00FF                                     ..\n"),
		(&["-o", "-1", "-p", "9-a.b"], "68690a\n"),
		(&["-i", "9-a.b"], "unsigned char __9_a_b[] = {\n  0x68, 0x69, 0x0a\n};\nunsigned int __9_a_b_len = 3;\n"),
		(&["\u{6587}\u{4ef6}"], "00000000: 7a68 0a                                  zh.\n"),
	] {
		assert_eq!(bench().run("xxd", args, b"").output(), expected, "{args:?}");
	}
	assert_eq!(bench().run("xxd", &["-p", "-s", "2"], b"piped").output(), "706564\n");
}

#[test]
fn turns_dumps_back_into_files() {
	let bench = bench();
	for form in [&[][..], &["-p"], &["-b"], &["-c", "3"]] {
		let dump = [form, &["data", "dump"]].concat();
		bench.run("xxd", &dump, b"").output();
		bench.run("xxd", &[&["-r"], form, &["dump", "back"]].concat(), b"").output();
		assert_eq!(fs::read(bench.dir.path().join("back")).unwrap(), DATA, "{form:?}");
	}
	// Gaps become zeros, also where there is no seeking.
	assert_eq!(bench.run("xxd", &["-r"], b"0: 61\r\n4: 62\r\n").output(), "a\0\0\0b");
}

#[test]
fn errors_have_the_codes_of_linux() {
	let bench = bench();
	for (args, code, message) in [
		(&["none"][..], 2, "xxd: none: No such file or directory\n"),
		(&["-r", "-e", "data"], 255, "xxd: Sorry, cannot revert this type of hexdump\n"),
		(&["-c", "300", "data"], 1, "xxd: invalid number of columns (max. 256).\n"),
		(&["-s", "-5"], 4, "xxd: Sorry, cannot seek.\n"),
	] {
		let run = bench.run("xxd", args, b"ab");
		assert_eq!((run.code, run.out.as_str(), run.err.replace('\r', "").as_str()), (code, "", message), "{args:?}");
	}
}

/// Places that do not fit into 32 bits, in a file with a hole.
#[test]
fn reaches_places_in_large_files() {
	const HOLE: u64 = 5 << 30;
	let bench = bench();
	let path = bench.dir.path().join("large");
	let mut file = File::create(&path).unwrap();
	#[cfg(windows)]
	assert!(Command::new("fsutil").args(["sparse", "setflag"]).arg(&path).stdout(Stdio::null()).status().unwrap().success());
	file.seek(SeekFrom::Start(HOLE)).unwrap();
	file.write_all(b"end").unwrap();
	drop(file);
	for place in ["0x140000000", "-3"] {
		let expected = "140000000: 656e 64                                  end\n";
		assert_eq!(bench.run("xxd", &["-s", place, "large"], b"").output(), expected, "{place}");
	}
	let expected = "5368709120: 656e 64                                  end\n";
	assert_eq!(bench.run("xxd", &["-d", "-s", "-3", "large"], b"").output(), expected);
}

/// As in `xxd large | head -1`.
#[test]
fn ends_quietly_when_nobody_reads_on() {
	for form in ["-g2", "-p", "-i"] {
		let mut child = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"))
			.args(["xxd", form])
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::piped())
			.spawn()
			.unwrap();
		drop(child.stdout.take());
		// It stops before it has read everything.
		let _ = child.stdin.take().unwrap().write_all(&vec![0; 1 << 20]);
		let output = child.wait_with_output().unwrap();
		assert_eq!(String::from_utf8_lossy(&output.stderr), "", "{form}");
		assert!(!output.status.success(), "{form}");
	}
}
