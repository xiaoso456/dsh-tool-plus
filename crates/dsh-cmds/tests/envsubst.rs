//! `envsubst` as people and scripts use it, through the compiled binary. What is
//! expected here was taken from GNU gettext 0.23.2 on Linux.

mod common;

use common::{Bench, Run};

/// `$NOPE` is not set.
const VARIABLES: &[(&str, &str)] = &[("A", "alpha"), ("B", "b c"), ("E", ""), ("_u", "under"), ("A1", "one")];

fn envsubst(args: &[&str], input: impl AsRef<[u8]>) -> Run {
	Bench::new(&[], VARIABLES).run("envsubst", args, input.as_ref())
}

#[test]
fn replaces_references_and_leaves_the_rest() {
	for (input, expected) in [
		("$A${B}$A\n", "alphab calpha\n"),
		("$A.$B-$A1 $_u", "alpha.b c-one under"),
		("[$E][$NOPE][${NOPE}]", "[][][]"),
		// The longest name counts.
		("$A_|${A}_", "|alpha_"),
		("$$A $${A} \\$A", "$alpha $alpha \\alpha"),
		("${${A}} ${A$B} ${A${B}", "${alpha} ${Ab c} ${Ab c"),
		("é$Aé", "éalphaé"),
		("a\0$A\r\n", "a\0alpha\r\n"),
		("", ""),
	] {
		assert_eq!(envsubst(&[], input).output(), expected, "{input:?}");
	}
	// It knows nothing else that a shell does.
	for text in [
		"$", "a$\n", "${", "${}", "${A", "${A }", "${ A}", "${A-x}", "${A:-x}", "${#A}", "$(A)", "$1", "${1}", "$$", "$-", "$?",
		"$变", "${变}", "${Aé}",
	] {
		assert_eq!(envsubst(&[], text).output(), text);
	}
}

#[test]
fn replaces_only_the_variables_that_the_format_mentions() {
	for (format, expected) in [
		("$A", "alpha ${B} $NOPE $A1"),
		("${B} and $NOPE", "$A b c  $A1"),
		("\\$A", "alpha ${B} $NOPE $A1"),
		("A B", "$A ${B} $NOPE $A1"),
		("", "$A ${B} $NOPE $A1"),
	] {
		assert_eq!(envsubst(&[format], "$A ${B} $NOPE $A1").output(), expected, "{format:?}");
	}
}

#[test]
fn lists_the_variables_of_a_format() {
	for (format, expected) in [("$B ${A} $B", "B\nA\nB\n"), ("$A$NOPE", "A\nNOPE\n"), ("${A-x} $1 $$ ${A plain", "")] {
		for option in ["-v", "--variables"] {
			assert_eq!(envsubst(&[option, format], "not read").output(), expected, "{option} {format:?}");
		}
	}
}

#[test]
fn finds_references_wherever_the_input_is_split() {
	let text = "$A ${B}é${A $E|".repeat(40_000);
	let expected = "alpha b cé${A |".repeat(40_000);
	// Each time a buffer ends at other places of the text.
	for before in ["", "x", "xx", "xxx", "xxxx"] {
		assert!(envsubst(&[], format!("{before}{text}")).output() == format!("{before}{expected}"), "{before}");
	}
}

#[test]
fn keeps_bytes_that_are_not_text() {
	assert_eq!(envsubst(&[], b"\xff$A\xfe").output(), "\u{fffd}alpha\u{fffd}");
}

#[test]
fn refuses_a_wrong_command_line() {
	const HINT: &str = "Try 'envsubst --help' for more information.\n";
	for (args, message) in [
		(&["$A", "$B"][..], "too many arguments\n".to_owned()),
		(&["-v", "$A", "$B"], "too many arguments\n".to_owned()),
		(&["-v"], "missing arguments\n".to_owned()),
		(&["-x"], format!("invalid option -- 'x'\n{HINT}")),
		(&["--bogus"], format!("unrecognized option '--bogus'\n{HINT}")),
	] {
		let run = envsubst(args, "$A");
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", format!("envsubst: {message}")), "{args:?}");
	}
	for option in ["-h", "--help", "-V", "--version"] {
		assert!(envsubst(&[option], "").output().contains("envsubst"), "{option}");
	}
}
