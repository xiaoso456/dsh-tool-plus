//! `rev` as people and scripts use it, through the compiled binary. What is expected
//! here was taken from util-linux 2.42.4, except in the test whose name starts with
//! `unlike`.

mod common;

use std::fs;

use common::{Bench, Run};

const NOT_TEXT: &str = "rev: fgetwc() failed: Invalid or incomplete multibyte or wide character\n";

fn rev(args: &[&str], input: &str) -> Run {
	Bench::new(&[], &[]).run("rev", args, input.as_bytes())
}

#[test]
fn reverses_the_characters_of_each_line() {
	for (input, expected) in [
		("abc\n123\n", "cba\n321\n"),
		// Nothing is added where the last line does not end.
		("abc\n123", "cba\n321"),
		("\n\na\n\n", "\n\na\n\n"),
		("", ""),
		("a\tb c\n", "c b\ta\n"),
		("你好abc\né中🙂b\n", "cba好你\nb🙂中é\n"),
		// Characters, not what is seen as one.
		("e\u{301}x\n", "x\u{301}e\n"),
		("ab\0cd\n", "dc\0ba\n"),
	] {
		assert_eq!(rev(&[], input).output(), expected, "{input:?}");
	}
}

#[test]
fn keeps_what_is_longer_than_a_buffer_whole() {
	let line = "abcdefghij你".repeat(30_000);
	let reversed: String = line.chars().rev().collect();
	assert!(rev(&[], &format!("{line}\nx\n{line}")).output() == format!("{reversed}\nx\n{reversed}"));
}

#[test]
fn takes_nul_as_the_end_of_a_line() {
	for (option, input, expected) in [
		("-0", "abc\0def\0ghi", "cba\0fed\0ihg"),
		("--zero", "abc\0123\0", "cba\x00321\0"),
		("-0", "abc\ndef\n", "\nfed\ncba"),
	] {
		assert_eq!(rev(&[option], input).output(), expected, "{option} {input:?}");
	}
}

#[test]
fn reads_the_files_it_is_given() {
	let bench = Bench::new(&[("abc", b"abc\ndef\n"), ("more", b"ghi\n"), ("bad", b"one\ntw\xffo\nthree\n"), ("-0", b"ab\n")], &[]);
	fs::create_dir(bench.dir.path().join("dir")).unwrap();
	let missing = |name: &str| format!("rev: cannot open {name}: No such file or directory\n");
	for (args, code, out, err) in [
		(&["abc", "more"][..], 0, "cba\nfed\nihg\n", String::new()),
		(&["--", "-0"], 0, "ba\n", String::new()),
		// It goes on after a file that it cannot open, and stops at one that it cannot read.
		(&["missing", "abc"], 1, "cba\nfed\n", missing("missing")),
		(&["", "more"], 1, "ihg\n", missing("")),
		(&["abc", "dir", "more"], 1, "cba\nfed\n", "rev: fgetwc() failed: Is a directory\n".into()),
		(&["abc", "bad", "more"], 1, "cba\nfed\neno\n", NOT_TEXT.into()),
		// Not the standard input.
		(&["-"], 1, "", missing("-")),
	] {
		let run = bench.run("rev", args, b"input\n");
		assert_eq!((run.code, run.out.as_str(), run.err), (code, out, err), "{args:?}");
	}
}

#[test]
fn refuses_options_that_it_does_not_have() {
	for (option, message) in [
		("-x", "invalid option -- 'x'"),
		("--bogus", "unrecognized option '--bogus'"),
		("--zero=1", "option '--zero' doesn't allow an argument"),
	] {
		let run = rev(&[option], "abc\n");
		let expected = format!("rev: {message}\nTry 'rev --help' for more information.\n");
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", expected), "{option}");
	}
	for option in ["-h", "--help", "-V", "--version"] {
		assert!(rev(&[option], "").output().contains("rev"), "{option}");
	}
}

/// The original drops the last line without a word when it ends within a character.
#[test]
fn unlike_the_original_tells_when_the_end_is_missing() {
	let run = Bench::new(&[], &[]).run("rev", &[], b"one\ntwo\xc3");
	assert_eq!((run.code, run.out.as_str(), run.err.as_str()), (1, "eno\n", NOT_TEXT));
}
