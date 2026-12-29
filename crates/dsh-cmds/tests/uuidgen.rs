//! `uuidgen` as people and scripts use it, through the compiled binary. What is
//! expected here was taken from util-linux 2.42.4.

mod common;

use std::{
	collections::HashSet,
	time::{SystemTime, UNIX_EPOCH},
};

use common::{Bench, Run};

fn uuidgen(args: &[&str]) -> Run {
	Bench::new(&[], &[]).run("uuidgen", args, b"")
}

/// The UUIDs of a run, of which each has to be one of this version.
#[track_caller]
fn uuids(args: &[&str], version: char) -> Vec<String> {
	let lines: Vec<String> = uuidgen(args).output().lines().map(str::to_owned).collect();
	for line in &lines {
		let shape: String = line.chars().map(|digit| if matches!(digit, '0'..='9' | 'a'..='f') { 'x' } else { digit }).collect();
		assert_eq!(shape, "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", "{args:?}");
		assert_eq!(line.chars().nth(14), Some(version), "{args:?}: {line}");
		assert!("89ab".contains(&line[19..20]), "{args:?}: {line}");
	}
	lines
}

#[test]
fn makes_each_kind() {
	for (args, version, count) in [
		(&[][..], '4', 1),
		(&["-r"], '4', 1),
		(&["-t"], '1', 1),
		(&["--time"], '1', 1),
		(&["-6"], '6', 1),
		(&["--time-v7"], '7', 1),
		(&["-r", "-r"], '4', 1),
		// Without a kind to use them for.
		(&["-x"], '4', 1),
		(&["-t", "ignored", "--", "-r"], '1', 1),
		(&["-C", "3"], '4', 3),
		(&["-C2", "-7"], '7', 2),
		(&["--count=010", "-6"], '6', 10),
		(&["-C", "0"], '4', 0),
	] {
		assert_eq!(uuids(args, version).len(), count, "{args:?}");
	}
}

#[test]
fn makes_no_uuid_twice() {
	for (option, version) in [("-r", '4'), ("-t", '1'), ("-6", '6'), ("-7", '7')] {
		let made = uuids(&[option, "-C", "5000"], version);
		assert_eq!(made.iter().collect::<HashSet<_>>().len(), 5000, "{option}");
	}
	let made = uuids(&["-6", "-C", "5000"], '6');
	assert!(made.is_sorted());
}

#[test]
fn tells_the_time_in_those_that_have_it() {
	let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs();
	// From 1582-10-15 to 1970, in 100 ns.
	const BEFORE_1970: u64 = 0x01b2_1dd2_1381_4000;
	for (option, version, ranges, start, units) in [
		("-t", '1', &[15..18, 9..13, 0..8][..], BEFORE_1970, 10_000_000),
		("-6", '6', &[0..8, 9..13, 15..18], BEFORE_1970, 10_000_000),
		("-7", '7', &[0..8, 9..13], 0, 1000),
	] {
		let uuid = &uuids(&[option], version)[0];
		let digits: String = ranges.iter().map(|range| &uuid[range.clone()]).collect();
		let made = (u64::from_str_radix(&digits, 16).unwrap() - start) / units;
		assert!((now..now + 60).contains(&made), "{uuid}: {made}, {now}");
	}
}

#[test]
fn makes_the_same_of_the_same_name() {
	for (args, md5, sha1) in [
		(&["-n", "@dns", "-N", "www.example.com"][..], "5df41881-3aed-3515-88a7-2f4a814cf09e", "2ed6657d-e927-568b-95e1-2665a8aea6a2"),
		(
			&["-n", "6BA7B810-9DAD-11D1-80B4-00C04FD430C8", "-N", "www.example.com"],
			"5df41881-3aed-3515-88a7-2f4a814cf09e",
			"2ed6657d-e927-568b-95e1-2665a8aea6a2",
		),
		(
			&["-x", "-n", "@dns", "-N", "7777772e6578616d706c652e636f6d"],
			"5df41881-3aed-3515-88a7-2f4a814cf09e",
			"2ed6657d-e927-568b-95e1-2665a8aea6a2",
		),
		(&["-n@dns", "-Na", "ignored"], "4c104dd0-4821-30d5-9ce3-0e7a1f8b7c0d", "4f3f2898-69e3-5a0d-820a-c4e87987dbce"),
		(&["-n", "@dns", "-N", "x", "-N", "a"], "4c104dd0-4821-30d5-9ce3-0e7a1f8b7c0d", "4f3f2898-69e3-5a0d-820a-c4e87987dbce"),
		(&["--hex", "-n", "@dns", "-N", "abcdef"], "0c38ed25-4f3b-3f5e-a436-719492cdb85b", "7bb4c8b6-4ded-5270-a765-51e8abcaf45c"),
		// A name may look like an option.
		(&["-n", "@dns", "-N", "--time"], "7a3b78df-26a3-3677-bcc5-d5c0dde7d4df", "2f8e99d6-1a19-54ca-8f6d-8eb96a142c78"),
	] {
		for (option, expected) in [("-m", md5), ("--md5", md5), ("-s", sha1), ("--sha1", sha1)] {
			assert_eq!(uuidgen(&[&[option], args].concat()).output(), format!("{expected}\n"), "{option} {args:?}");
		}
	}
	for (namespace, name, expected) in [
		("@url", "www.example.com", "a777199a-c522-31c4-8f4b-335feec7215b"),
		("@oid", "www.example.com", "c2c1e4de-6589-389e-9375-32a90c6a83a8"),
		("@x500", "www.example.com", "f4ea5e25-91d4-38b0-b74f-af6c57210cae"),
		("@dns", "", "c87ee674-4ddc-3efe-a74e-dfe25da5d7b3"),
		("@dns", "名前", "82fb302d-49b6-3a38-96d4-6caaf51fba89"),
	] {
		assert_eq!(uuidgen(&["-m", "-n", namespace, "-N", name]).output(), format!("{expected}\n"), "{namespace} {name:?}");
	}
}

#[test]
fn refuses_what_does_not_go_together_or_is_not_valid() {
	let hint = |message: &str| format!("{message}\nTry 'uuidgen --help' for more information.");
	let both = |one: &str, other: &str| format!("options --{one} and --{other} cannot be combined");
	for (args, message) in [
		(&["-r", "-t"][..], both("random", "time")),
		(&["-76"], both("time-v7", "time-v6")),
		(&["-m", "-s", "-n", "@dns", "-N", "a"], both("md5", "sha1")),
		(&["-m", "-n", "@dns", "-N", "a", "-C", "3"], both("md5", "count")),
		(&["-t", "-n", "@dns", "-N", "a"], both("time", "namespace")),
		(&["-r", "-N", "a"], both("random", "name")),
		(&["-m"], hint("--md5 or --sha1 requires --namespace argument")),
		(&["-m", "-n", "@dns"], hint("--namespace requires --name argument")),
		(&["-s", "-N", "a"], hint("--name requires --namespace argument")),
		(&["-n", "@dns", "-N", "a"], hint("--namespace requires --md5 or --sha1")),
		(&["-m", "-n", "@DNS", "-N", "a"], hint("unknown namespace alias: '@DNS'")),
		(&["-m", "-n", "dns", "-N", "a"], hint("invalid uuid for namespace: 'dns'")),
		(&["-m", "-n", "6ba7b8109dad11d180b400c04fd430c8", "-N", "a"], hint("invalid uuid for namespace: '6ba7b8109dad11d180b400c04fd430c8'")),
		(&["-m", "-x", "-n", "@dns", "-N", "616"], hint("not a valid hex string")),
		(&["-m", "-x", "-n", "@dns", "-N", "61 62"], hint("not a valid hex string")),
		(&["-C", "x"], "invalid count: 'x'".into()),
		(&["-C", "-1"], "invalid count: '-1': Numerical result out of range".into()),
		(&["-C"], hint("option requires an argument -- 'C'")),
		(&["-z"], hint("invalid option -- 'z'")),
		(&["--time-v"], hint("option '--time-v' is ambiguous; possibilities: '--time-v6' '--time-v7'")),
	] {
		let run = uuidgen(args);
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", format!("uuidgen: {message}\n")), "{args:?}");
	}
	for option in ["-h", "--help", "-V", "--version"] {
		assert!(uuidgen(&[option]).output().contains("uuidgen"), "{option}");
	}
}
