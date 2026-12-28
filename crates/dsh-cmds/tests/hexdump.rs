//! `hexdump` as people and scripts use it, through the compiled binary. What is
//! expected here was taken from util-linux 2.42.4, except in the tests at the end,
//! whose names start with `unlike`: there the original fails.

use std::{
	fs,
	io::Write,
	process::{Command, Stdio},
	thread,
};

use tempfile::TempDir;

struct Run {
	code: i32,
	out: String,
	err: String,
}

/// A directory with some files in it.
struct Bench {
	dir: TempDir,
}

const LETTERS: &[u8] = b"abcdefghijklmnopqrstuvwxyz\n\0\x01\x80\xff";

impl Bench {
	fn new() -> Self {
		let bench = Self { dir: tempfile::tempdir().unwrap() };
		bench.write("letters", LETTERS);
		bench.write("five", b"hello");
		bench.write("empty", b"");
		bench.write("same", [[b'A'; 48].as_slice(), &[b'B'; 16], &[b'A'; 40]].concat());
		bench
	}

	fn write(&self, name: &str, data: impl AsRef<[u8]>) {
		fs::write(self.dir.path().join(name), data).unwrap();
	}

	fn run_as(&self, name: &str, args: &[&str], input: &[u8]) -> Run {
		let mut child = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"))
			.arg(name)
			.args(args)
			.current_dir(self.dir.path())
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::piped())
			.spawn()
			.expect("the program");
		let mut stdin = child.stdin.take().unwrap();
		let output = thread::scope(|scope| {
			// Nobody reads it in most cases.
			scope.spawn(move || drop(stdin.write_all(input)));
			child.wait_with_output().unwrap()
		});
		let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
		Run { code: output.status.code().unwrap_or(-1), out: text(&output.stdout), err: text(&output.stderr) }
	}

	fn run(&self, args: &[&str]) -> Run {
		self.run_as("hexdump", args, b"")
	}

	/// What is printed, when nothing goes wrong.
	#[track_caller]
	fn dump(&self, args: &[&str]) -> String {
		let run = self.run(args);
		assert_eq!((run.code, run.err.as_str()), (0, ""), "{args:?}");
		run.out
	}
}

#[test]
fn shows_bytes_in_the_layouts_that_have_an_option() {
	let bench = Bench::new();
	// Without the spaces at the ends of the lines, whose number is compared below.
	for (option, expected) in [
		(
			"-v",
			"
0000000 6261 6463 6665 6867 6a69 6c6b 6e6d 706f
0000010 7271 7473 7675 7877 7a79 000a 8001 00ff
000001f
",
		),
		(
			"-b",
			"
0000000 141 142 143 144 145 146 147 150 151 152 153 154 155 156 157 160
0000010 161 162 163 164 165 166 167 170 171 172 012 000 001 200 377
000001f
",
		),
		(
			"-X",
			"
0000000  61  62  63  64  65  66  67  68  69  6a  6b  6c  6d  6e  6f  70
0000010  71  72  73  74  75  76  77  78  79  7a  0a  00  01  80  ff
000001f
",
		),
		(
			"-c",
			"
0000000   a   b   c   d   e   f   g   h   i   j   k   l   m   n   o   p
0000010   q   r   s   t   u   v   w   x   y   z  \\n  \\0 001 200 377
000001f
",
		),
		(
			"-C",
			"
00000000  61 62 63 64 65 66 67 68  69 6a 6b 6c 6d 6e 6f 70  |abcdefghijklmnop|
00000010  71 72 73 74 75 76 77 78  79 7a 0a 00 01 80 ff     |qrstuvwxyz.....|
0000001f
",
		),
		(
			"-d",
			"
0000000   25185   25699   26213   26727   27241   27755   28269   28783
0000010   29297   29811   30325   30839   31353   00010   32769   00255
000001f
",
		),
		(
			"-o",
			"
0000000  061141  062143  063145  064147  065151  066153  067155  070157
0000010  071161  072163  073165  074167  075171  000012  100001  000377
000001f
",
		),
		(
			"-x",
			"
0000000    6261    6463    6665    6867    6a69    6c6b    6e6d    706f
0000010    7271    7473    7675    7877    7a79    000a    8001    00ff
000001f
",
		),
	] {
		let out = bench.dump(&[option, "letters"]);
		let trimmed: String = out.lines().map(|line| format!("{}\n", line.trim_end())).collect();
		assert_eq!(trimmed, expected.trim_start_matches('\n'), "{option}");
		if option != "-C" {
			let widths: Vec<_> = out.lines().map(str::len).collect();
			assert_eq!(widths[0], widths[1], "{option}: lines are filled with spaces");
		}
	}
}

#[test]
fn shows_each_block_in_all_layouts_that_are_given() {
	let bench = Bench::new();
	let blank = " ".repeat(44);
	assert_eq!(
		bench.dump(&["-bC", "five"]),
		format!(
			"0000000 150 145 154 154 157{blank}\n00000000  68 65 6c 6c 6f{}|hello|\n00000005\n",
			" ".repeat(36)
		)
	);
}

#[test]
fn hd_is_canonical_unless_told_otherwise() {
	let bench = Bench::new();
	let run = |args: &[&str]| bench.run_as("hd", args, b"").out;
	assert_eq!(run(&["letters"]), bench.dump(&["-C", "letters"]));
	assert_eq!(run(&["-x", "letters"]), bench.dump(&["-x", "letters"]));
}

#[test]
fn shows_a_star_for_blocks_like_the_one_before() {
	let bench = Bench::new();
	let a = "4141 ".repeat(8);
	let (a, b) = (a.trim_end(), a.replace("41", "42"));
	assert_eq!(
		bench.dump(&["same"]),
		format!(
			"0000000 {a}\n*\n0000030 {}\n0000040 {a}\n*\n0000060 4141 4141 4141 4141{}\n0000068\n",
			b.trim_end(),
			" ".repeat(20)
		)
	);
	assert_eq!(bench.dump(&["-v", "same"]).lines().count(), 8);
}

#[test]
fn reads_only_the_part_that_is_asked_for() {
	let bench = Bench::new();
	let format = r#""%_ad:" "%_c""#;
	for (args, expected) in [
		(&["-s3", "-n4", "letters"][..], "3:d4:e5:f6:g"),
		(&["-s", "0x3", "-n", "03", "letters"], "3:d4:e5:f"),
		(&["--skip=3", "--length=2", "letters"], "3:d4:e"),
		// Files are one after another, and offsets go on.
		(&["-s4", "five", "five", "-n2"], "4:o5:h"),
		(&["-s7", "-n1", "five", "empty", "five"], "7:l"),
		(&["-n0", "letters"], ""),
		(&["-s", "1K", "letters"], ""),
	] {
		assert_eq!(bench.dump(&[&["-e", format], args].concat()), expected, "{args:?}");
	}
	for (args, expected) in [
		(&["empty"][..], ""),
		(&["-s5", "five"], "0000005\n"),
		(&["-s99", "five", "five"], "000000a\n"),
		(&["-n0", "-s3", "five"], ""),
	] {
		assert_eq!(bench.dump(args), expected, "{args:?}");
	}
}

#[test]
fn applies_formats() {
	let bench = Bench::new();
	for (format, expected) in [
		// Times, bytes, and the last space, which is left out.
		(r#"5/1 "%02x ""#, "68 65 6c 6c 6f"),
		(r#"5/1 "%02x " "|""#, "68 65 6c 6c 6f|"),
		(r#"2/2 "%04x ""#, "6568 6c6c006f     "),
		(r#"2 / 2 "%x,""#, "6568,6c6c,6f,,"),
		(r#""%c""#, "hello"),
		(r#"2/1 "%c" ".""#, "he.ll.o."),
		(r#""%c%c-""#, "he-ll-o-"),
		(r#"1/3 "%5s|""#, "  hel|   lo|"),
		(r#""%.2s|""#, "he|ll|o|"),
		(r#""%_ad%c%_ax""#, "0h11e22l33l44o5"),
		// Text needs no data, but data is what everything is repeated for.
		(r#""foo""#, ""),
		(r#"1/5 "foo""#, "foo"),
		(r#"2 "" "%x""#, "6c6c65686f"),
		(r#""%c" "%_Ad bytes""#, "hello5 bytes"),
		(r#"5/1 "%c" "\q\a""#, "helloq\u{7}"),
	] {
		let out = bench.dump(&["-ve", format, "five"]);
		assert_eq!(out, expected, "{format}");
	}
}

#[test]
fn shows_values_as_printf_does() {
	let bench = Bench::new();
	let data = [&[0xff, 0xfe, 0x0a, 0x00][..], &1.5_f32.to_ne_bytes(), &(-1234.5678_f64).to_ne_bytes()].concat();
	bench.write("values", data);
	for (part, format, expected) in [
		("0+1", "%d|%5d|%-5d|%+d|%05d", "-1|   -1|-1   |-1|-0001"),
		("2+1", "%d|%5d|%-5d|%+d|% d|%05d|%.3d|%5.3d", "10|   10|10   |+10| 10|00010|010|  010"),
		("2+1", "%o|%#o|%x|%#x|%X|%#X|%#06x|%u", "12|012|a|0xa|A|0XA|0x000a|10"),
		("3+1", "%d|%.0d|%#x|%#o|%.0x", "0||0|0|"),
		("2+1", "%_c|%5_c|%-5_c|%_u|%_p", r"\n|   \n|\n   |lf|."),
		("0+1", "%_c|%_u|%_p", "377|ff|."),
		("0+2", "%d|%u|%x", "-257|65279|feff"),
		("4+4", "%f|%e|%g|%.0f|%8.2f|%-8.1f|%G", "1.500000|1.500000e+00|1.5|2|    1.50|1.5     |1.5"),
		("8+8", "%f|%.2e|%g|%012.1f|%.10g|%#.0f", "-1234.567800|-1.23e+03|-1234.57|-000001234.6|-1234.5678|-1235."),
	] {
		let (skip, length) = part.split_once('+').unwrap();
		for (single, expected) in format.split('|').zip(expected.split('|')) {
			let format = format!("1/{length} \"{single}\"");
			assert_eq!(bench.dump(&["-s", skip, "-n", length, "-e", &format, "values"]), expected, "{part} {single}");
		}
	}
}

#[test]
fn reads_formats_from_a_file() {
	let bench = Bench::new();
	bench.write("formats", "# bytes\n\n  \"%_ax\" 5/1 \" %02x\"\n\"=\" 5/1 \"%_p\" \"\\n\"\r\n");
	assert_eq!(bench.dump(&["-f", "formats", "five"]), "0 68 65 6c 6c 6f=hello\n");
	// Formats of all kinds are applied in the order they are given.
	assert_eq!(bench.dump(&["-e", "\"<\"", "-f", "formats", "-e", "\">\"", "five"]), "<0 68 65 6c 6c 6f=hello\n>");
}

#[test]
fn colors_what_the_rules_say() {
	let bench = Bench::new();
	let red = |text: &str| format!("\x1b[31m{text}\x1b[0m");
	let green = |text: &str| format!("\x1b[32m{text}\x1b[0m");
	for (rules, expected) in [
		("red", [red("68"), red("65"), red("6c"), red("6c"), red("6f")]),
		("red:0x6c", ["68".into(), "65".into(), red("6c"), red("6c"), "6f".into()]),
		("red:0154@3", ["68".into(), "65".into(), "6c".into(), red("6c"), "6f".into()]),
		("red:h,green:o", [red("68"), "65".into(), "6c".into(), "6c".into(), green("6f")]),
		("red@1-2", ["68".into(), red("65"), red("6c"), "6c".into(), "6f".into()]),
		("green:0x65@1-2,!red:0x65@1-2", ["68".into(), green("65"), red("6c"), "6c".into(), "6f".into()]),
		("nocolor", ["68", "65", "6c", "6c", "6f"].map(Into::into)),
	] {
		let format = format!("5/1 \"%x_L[{rules}]\"");
		assert_eq!(bench.dump(&["-Lalways", "-e", &format, "five"]), expected.concat(), "{rules}");
		for option in ["-L", "-L=auto", "--color=never", "-v"] {
			assert_eq!(bench.dump(&[option, "-e", &format, "five"]), "68656c6c6f", "{option}");
		}
	}
	let out = bench.dump(&["--color=always", "-e", r#""%_Ad_L[red]\n""#, "-e", r#""%_ad_L[green:0]" 5/1 "%_p""#, "five"]);
	assert_eq!(out, format!("{}hello\x1b[31m5\x1b[0m\n", green("0")));
}

#[test]
fn goes_on_without_files_that_cannot_be_read() {
	let bench = Bench::new();
	fs::create_dir(bench.dir.path().join("folder")).unwrap();
	let missing = "hexdump: missing: No such file or directory\n";
	for (files, out, err, code) in [
		(&["missing", "five"][..], "hello", missing.to_string(), 1),
		(&["five", "missing", "five"], "hellohello", missing.to_string(), 1),
		(&["missing"], "", format!("{missing}hexdump: all input file arguments failed\n"), 1),
		(&["folder", "five"], "hello", "hexdump: folder: Is a directory\n".into(), 0),
	] {
		let run = bench.run(&[&["-ve", r#""%c""#], files].concat());
		assert_eq!((run.out.as_str(), run.err, run.code), (out, err, code), "{files:?}");
	}
}

#[test]
fn explains_what_it_cannot_do() {
	let bench = Bench::new();
	for (args, expected) in [
		(&["-n", "x"][..], "failed to parse length: 'x': Invalid argument"),
		(&["-s", "16E"], "failed to parse offset: '16E': Numerical result out of range"),
		(&["-Lmaybe"], "unsupported color mode: maybe"),
		(&["-f", "missing"], "can't read missing: No such file or directory"),
		(&["-e", "%x"], "bad format {%x}"),
		(&["-e", "1x \"%x\""], "bad format {1x \"%x\"}"),
		(&["-e", "\"%\""], "bad format {%}"),
		(&["-e", "\"%q\""], "bad conversion character %q"),
		(&["-e", "\"%_aq\""], "bad conversion character %_aq"),
		(&["-e", "1/3 \"%d\""], "bad byte count for conversion character d"),
		(&["-e", "1/4 \"%d%d\""], "byte count with multiple conversion characters"),
		(&["-e", "\"%s\""], "%s requires a precision or a byte count"),
		(&["-Lalways", "-e", "\"%x_L[red:ab]\""], "bad byte count for conversion character _L"),
	] {
		let run = bench.run(&[args, &["five"]].concat());
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", format!("hexdump: {expected}\n")), "{args:?}");
	}
	for (args, expected) in [
		(&["-Z"][..], "invalid option -- 'Z'"),
		(&["-e"], "option requires an argument -- 'e'"),
		(&["--canonical=1"], "option '--canonical' doesn't allow an argument"),
	] {
		let run = bench.run(args);
		let hint = "Try 'hexdump --help' for more information.";
		assert_eq!(run.code, 1);
		assert!(run.err.ends_with(&format!("{expected}\n{hint}\n")), "{args:?}: {}", run.err);
	}
}

#[test]
fn takes_what_follows_a_double_dash_as_files() {
	let bench = Bench::new();
	bench.write("-Z", "x");
	assert_eq!(bench.dump(&["-e", r#""%c""#, "--", "-Z"]), "x");
}

#[test]
fn shows_large_input_as_it_shows_small_parts_of_it() {
	let bench = Bench::new();
	// No whole number of blocks, and every pair of bytes is in it.
	let data: Vec<u8> = (0..300_001_u32).flat_map(|number| (number as u16).to_ne_bytes()).chain([7]).collect();
	bench.write("data", &data);
	for option in ["-x", "-d", "-C"] {
		let out = bench.run_as("hexdump", &[option], &data).out;
		assert_eq!(out, bench.dump(&[option, "data"]), "{option}");
		let lines: Vec<_> = out.lines().collect();
		assert_eq!(lines.len(), data.len().div_ceil(16) + 1, "{option}");
		for line in [0, 16_383, 16_384, 20_000, 37_500] {
			let part = bench.dump(&[option, "-s", &(line * 16).to_string(), "-n16", "data"]);
			assert_eq!(part.lines().next(), Some(lines[line]), "{option} {line}");
		}
	}
}

#[cfg(unix)]
#[test]
fn stops_at_the_length_when_the_input_has_no_end() {
	let out = Bench::new().dump(&["-n64", "/dev/zero"]);
	assert_eq!(out, format!("0000000 {}\n*\n0000040\n", "0000 ".repeat(8).trim_end()));
}

#[test]
fn unlike_the_original_an_escape_may_stand_before_other_text() {
	let bench = Bench::new();
	assert_eq!(bench.dump(&["-ve", r#""\t%c|""#, "five"]), "\th|\te|\tl|\tl|\to|");
	assert_eq!(bench.dump(&["-e", r#""a\nb%c""#, "-n1", "five"]), "a\nbh");
}

#[test]
fn unlike_the_original_a_text_may_have_a_range_of_offsets() {
	let out = Bench::new().dump(&["-Lalways", "-e", r#"5/1 "%_p_L[red:l@0-2]""#, "five"]);
	assert_eq!(out, "he\x1b[31ml\x1b[0mlo");
}

#[test]
fn unlike_the_original_a_pipe_can_be_skipped() {
	let bench = Bench::new();
	for args in [&["-s2"][..], &["-s2", "-"]] {
		let run = bench.run_as("hexdump", &[&["-ve", r#""%_ad%c""#], args].concat(), b"hello");
		assert_eq!((run.code, run.out.as_str(), run.err.as_str()), (0, "2l3l4o", ""), "{args:?}");
	}
}
