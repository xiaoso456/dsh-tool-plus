//! `bc` as scripts use it, through the compiled binary. What is expected here
//! was taken from GNU bc.

use std::{
	fs,
	io::Write,
	path::Path,
	process::{Command, Stdio},
};

struct Bc {
	command: Command,
}

struct Run {
	code: i32,
	out: String,
	err: String,
}

fn text(bytes: &[u8]) -> String {
	String::from_utf8_lossy(bytes).replace('\r', "")
}

impl Bc {
	fn new(args: &[&str]) -> Self {
		let mut command = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"));
		command.arg("bc").args(args);
		for name in ["BC_LINE_LENGTH", "BC_ENV_ARGS", "POSIXLY_CORRECT"] {
			command.env_remove(name);
		}
		Self { command }
	}

	fn env(mut self, name: &str, value: &str) -> Self {
		self.command.env(name, value);
		self
	}

	fn within(mut self, dir: &Path) -> Self {
		self.command.current_dir(dir);
		self
	}

	fn feed(mut self, input: &str) -> Run {
		let mut child =
			self.command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
		let mut stdin = child.stdin.take().unwrap();
		let input = input.to_owned();
		let writer = std::thread::spawn(move || stdin.write_all(input.as_bytes()));
		let output = child.wait_with_output().unwrap();
		// It may well stop before it read everything.
		let _ = writer.join().unwrap();
		Run { code: output.status.code().unwrap_or(-1), out: text(&output.stdout), err: text(&output.stderr) }
	}
}

fn check(args: &[&str], cases: &[(&str, &str)]) {
	for (program, expected) in cases {
		let run = Bc::new(args).feed(&format!("{program}\n"));
		assert_eq!((run.out.as_str(), run.err.as_str(), run.code), (*expected, "", 0), "{program}");
	}
}

/// Programs with what they write to standard error, up to the message itself.
fn check_messages(args: &[&str], cases: &[(&str, &str, &[&str])]) {
	for (program, expected, messages) in cases {
		let run = Bc::new(args).feed(&format!("{program}\n"));
		assert_eq!((run.out.as_str(), run.code), (*expected, 0), "{program}: {}", run.err);
		let lines: Vec<&str> = run.err.lines().collect();
		assert_eq!(lines.len(), messages.len(), "{program}: {}", run.err);
		for (line, message) in lines.iter().zip(*messages) {
			assert!(line.ends_with(message), "{program}: {line}");
		}
	}
}

/// The tests of the bc by Gavin Howard, as far as they are about the common language.
#[test]
fn passes_the_tests_of_another_bc() {
	let tests = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/howard-bc");
	let mut count = 0;
	for entry in fs::read_dir(&tests).unwrap() {
		let path = entry.unwrap().path();
		let name = path.file_stem().unwrap().to_str().unwrap();
		let Ok(expected) = fs::read(tests.join(format!("{name}_results.txt"))) else { continue };
		let run = Bc::new(&["-lq", path.to_str().unwrap()]).feed("halt\n");
		assert_eq!(run.out, text(&expected), "{name}: {}", run.err);
		count += 1;
	}
	assert!(count > 0);
}

#[test]
fn computes_with_the_scale_of_each_operation() {
	check(&[], &[
		("1/3; scale=5; 1/3; 7%-3; -7/2", "0\n.33333\n.00001\n-3.50000\n"),
		("scale=3; 1.234*1.234; 5%.03; -1.5%1", "1.522\n.00002\n0\n"),
		("1.10+2.2; 1-1.00; -0.0; scale(1.200); length(-12.30)", "3.30\n0\n0\n3\n4\n"),
		("length(0); length(.001); length(0.50); length(0.00)", "1\n3\n2\n2\n"),
		("scale=3; .5^3; 1.1^-2; 0^0; 0^1; 2^(-1)", ".125\n.826\n1\n0\n.500\n"),
		("scale=5; sqrt(4); sqrt(1); sqrt(0); sqrt(2)", "2.00000\n1\n0\n1.41421\n"),
		("170141183460469231731687303715884105727+1", "170141183460469231731687303715884105728\n"),
		("-170141183460469231731687303715884105728*-1", "170141183460469231731687303715884105728\n"),
		("(10^40+1)%10^20; (10^40+1)/10^39; 10^40>10^39; 10^40==10.0^40", "1\n10\n1\n1\n"),
	]);
}

#[test]
fn binds_operators_the_way_gnu_bc_does() {
	check(&[], &[
		("-2^2; 2^3^2; 2^-3^2; 2-3-4; 2+3*4", "4\n512\n512\n-5\n14\n"),
		("a=3<5; a; b=c=4; b; 2+d=3; d", "1\n3\n4\n5\n3\n"),
		("!1==2; !0+1; 1+!0; 1||0&&0; 1<2<3", "1\n0\n2\n1\n1\n"),
		("0 && (x=1); x; 1 || (x=1); x", "0\n0\n1\n0\n"),
		("a=5; a -1; a--; --a; a++; -a", "4\n5\n3\n3\n-4\n"),
		("a=7; a+=1; a; a/=2; a; a^=2; a; a%=5; a; (a=1)", "8\n4\n16\n1\n1\n"),
	]);
}

#[test]
fn reads_and_writes_numbers_in_other_bases() {
	check(&[], &[
		("ibase=16; FF; F.F; .B; ibase=A; FF; F; 0F; F.F", "255\n15.9\n.6\n99\n15\n15\n9.9\n"),
		("ibase=2; 1.01; .1; ibase=1010; 9", "1.25\n.5\n9\n"),
		("ibase=36; Z; ZZ; 10", "35\n1295\n36\n"),
		("obase=16; 255; -255.5; scale=10; 1/3; 5.00", "FF\n-FF.8\n.555555553\n5.00\n"),
		("obase=2; 5.5; 0", "101.1000\n0\n"),
		("obase=100; 12345; scale=5; 1/3; -12345.678", " 01 23 45\n.33 33 30\n- 01 23 45.67 80\n"),
		("define f() { return FF; }\nibase=16; f(); ibase=A; f()", "255\n99\n"),
	]);
}

#[test]
fn runs_statements() {
	check(&[], &[
		("if (0) 5 else 6; if (1) if (0) 1 else 2; if (1)\n3", "6\n2\n3\n"),
		("while (1) { if (i++ > 5) { break; } else { continue; }; 99 }; i", "7\n"),
		("for (i=0; i<3; i++) { for (;;) { break }; i }", "0\n1\n2\n"),
		("for (i=0; i<4; i++) { if (i==1) continue; i }", "0\n2\n3\n"),
		("{1; 2\n3}; 4;; 5", "1\n2\n3\n4\n5\n"),
		("\"a\\n\"; print \"b\\n\\q\\\\\", 1+1, \"\\t\"; 5; last; .+1", "a\\nb\n\"\\2\t5\n5\n6\n"),
		("x = 5 /* one\ntwo */ + 1 # three\nx; 1\\\n2", "6\n12\n"),
		("1; halt; 2", "1\n"),
		("1\n2; quit", "1\n"),
	]);
	// The last line counts without its end as well.
	assert_eq!(Bc::new(&[]).feed("6*7").out, "42\n");
}

#[test]
fn calls_functions_with_their_own_variables() {
	check(&[], &[
		("define f(x) { auto y; y = x*2; return y+z; }\nz=1; y=9; f(3); y", "7\n9\n"),
		("define f(n) { if (n == 0) return 0; return 1+f(n-1); }\nf(20000)", "20000\n"),
		("define f(x) { x }\nf(3)", "3\n0\n"),
		("define void f(x) { x }\nf(3)", "3\n"),
		("define f(a[]) { a[0]=5; return a[0]; }\na[0]=1; f(a[]); a[0]", "5\n1\n"),
		("define void f(*a[]) { a[100]=5; }\nf(b[]); b[100]; a[100]", "5\n0\n"),
		("define f(a[], b[]) { return a[0]*10+b[0]; }\na[0]=1; b[0]=2; f(b[], a[])", "21\n"),
		("define f(x) { auto a[]; a[1]=x; if (x) x=f(x-1); return a[1]; }\nf(3); a[1]", "3\n0\n"),
	]);
}

#[test]
fn has_the_math_library() {
	check(&["-l"], &[
		("scale; e(1); l(2); a(1); s(1); c(1); j(1,1)", concat!(
			"20\n2.71828182845904523536\n.69314718055994530941\n.78539816339744830961\n",
			".84147098480789650665\n.54030230586813971740\n.44005058574493351595\n",
		)),
		("e(0); l(1); s(0); s(2*a(1)); e(-50)", "1.00000000000000000000\n0\n0\n1.00000000000000000000\n0\n"),
		("scale=60; 4*a(1)", "3.141592653589793238462643383279502884197169399375105820974944\n"),
		("ibase=16; e(1); scale=5; l(0)", "2.71828182845904523536\n-99999.00000\n"),
		("define e(x) { return 7; }\ne(1); a=3; s(1); a", "7\n.84147098480789650665\n3\n"),
	]);
}

#[test]
fn cuts_long_lines() {
	let number = format!("{}\\\n{}\n", "1".repeat(68), "1".repeat(12));
	check(&[], &[
		(&"1".repeat(80), &number),
		(&format!("print \"{}\"; 11111", "1".repeat(75)), &number),
		(&"1".repeat(68), &format!("{}\n", "1".repeat(68))),
	]);
	for (length, expected) in [("0", "1".repeat(80) + "\n"), ("2", number), ("50", format!("{}\\\n{}\n", "1".repeat(48), "1".repeat(32)))] {
		assert_eq!(Bc::new(&[]).env("BC_LINE_LENGTH", length).feed(&"1".repeat(80)).out, expected, "{length}");
	}
}

#[test]
fn drops_what_is_wrong_and_goes_on() {
	check_messages(&[], &[
		("1; 2 3; 4\n5", "5\n", &["(standard_in) 1: syntax error"]),
		("1 +\n2", "2\n", &["(standard_in) 2: syntax error"]),
		("define f(x) {\n1 1\nreturn x\n}\n5", "5\n", &["(standard_in) 2: syntax error"]),
		("if (0) {\n1\n}\nelse {\n2\n}\n3", "3\n", &["(standard_in) 4: syntax error"]),
		("1 @ 2\n3", "3\n", &["(standard_in) 1: illegal character: @", "(standard_in) 1: syntax error"]),
		("1\n2 /* a\n3", "1\n", &["EOF encountered in a comment.", "(standard_in) 2: syntax error"]),
		("1; 1/0; 2\n3", "1\n3\n", &["Divide by zero"]),
		("1%0; 2\nsqrt(-1)\n0^-1\n3", "3\n", &["Modulo by zero", "Square root of a negative number", "divide by zero"]),
		("f(1)\n3", "3\n", &["Runtime error (func=(main), adr=2): Function f not defined."]),
		("define f(x) { return 1/x; }\nx=5; f(0); 1\nx", "5\n", &["Divide by zero"]),
		("define f(x) { return x; }\nf()\nf(a[])", "", &["Parameter number mismatch", "Parameter type mismatch parameter x."]),
		("a[-1]\na[16777216]\na[0.5]", "", &["Array a subscript out of bounds."; 3]),
		("scale=-1; scale; ibase=1; ibase=A; obase=0", "0\n", &["negative scale, set to 0", "ibase too small, set to 2", "obase too small, set to 2"]),
		("2^1.5", "2\n", &["non-zero scale in exponent"]),
		("break\nreturn\ndefine f(x) { auto x; }", "", &["Break outside a for/while", "Return outside of a function.", "variable in both parameter and auto lists"]),
		("define void f() { }\n1+f()\na=f()\nf()", "", &["void expression with +", "Assignment of a void expression"]),
		("define f(x) { return f(x+1); }\nf(1)\n2", "2\n", &["Function calls nested too deep"]),
	]);
}

#[test]
fn deep_nesting_is_an_error_and_not_a_crash() {
	let run = Bc::new(&[]).feed(&format!("{}1{}\n{}\n5\n", "(".repeat(100_000), ")".repeat(100_000), "-".repeat(3) + &"- ".repeat(100_000)));
	assert_eq!((run.out.as_str(), run.code), ("5\n", 0), "{}", run.err);
	assert_eq!(Bc::new(&[]).feed(&format!("{}7{}\n", "(".repeat(400), ")".repeat(400))).out, "7\n");
}

#[test]
fn tells_apart_what_posix_does_not_have() {
	let program = "print 1\n(1<2)\n1<2\nabc=5\n1||0\n6";
	check_messages(&["-w"], &[(program, "11\n1\n1\n6\n", &[
		"(Warning) print statement",
		"(Warning) comparison in expression",
		"(Warning) multiple letter name - abc",
		"(Warning) || operator",
	])]);
	check_messages(&["-s"], &[(program, "1\n6\n", &[
		"Error: print statement",
		"Error: comparison in expression",
		"Error: multiple letter name - abc",
		"Error: || operator",
	])]);
	assert!(Bc::new(&[]).env("POSIXLY_CORRECT", "1").feed("print 1\n").err.contains("Error: print statement"));
}

#[test]
fn takes_the_program_from_files_and_then_from_standard_input() {
	let dir = tempfile::tempdir().unwrap();
	fs::write(dir.path().join("one"), "define f(x) { return x+1; }\n1 1\n").unwrap();
	fs::write(dir.path().join("two"), "f(1)").unwrap();
	let run = Bc::new(&["one", "two"]).within(dir.path()).feed("f(2)\n");
	assert_eq!((run.out.as_str(), run.err.as_str(), run.code), ("2\n3\n", "one 2: syntax error\n", 0));

	let run = Bc::new(&["two"]).within(dir.path()).env("BC_ENV_ARGS", "-l one").feed("scale\n");
	assert_eq!(run.out, "2\n20\n");

	let run = Bc::new(&["none"]).within(dir.path()).feed("1\n");
	assert_eq!((run.out.as_str(), run.err.as_str(), run.code), ("", "File none is unavailable.\n", 1));
}

#[test]
fn asks_for_numbers_with_read() {
	let dir = tempfile::tempdir().unwrap();
	fs::write(dir.path().join("sum"), "ibase=16; read()+read(); read(); read()\nquit\n").unwrap();
	let run = Bc::new(&["sum"]).within(dir.path()).feed("FF\n -1.8 2\n");
	assert_eq!(run.out, "253.5\n2\n0\n", "{}", run.err);
	// The program may be there as well.
	assert_eq!(Bc::new(&[]).feed("x=read(); x*2\n21\n5\n").out, "42\n5\n");
}

/// A program that talks to it must get the answer before it sends more.
#[test]
fn answers_line_by_line() {
	use std::io::{BufRead, BufReader};
	let mut child = Bc::new(&[]).command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
	let mut stdin = child.stdin.take().unwrap();
	let mut stdout = BufReader::new(child.stdout.take().unwrap());
	for number in 1..4 {
		writeln!(stdin, "{number}*2").unwrap();
		let mut answer = String::new();
		stdout.read_line(&mut answer).unwrap();
		assert_eq!(answer.trim(), (number * 2).to_string());
	}
	drop(stdin);
	assert!(child.wait().unwrap().success());
}

#[test]
fn explains_itself() {
	for (option, start) in [("--help", "usage: bc "), ("-v", "bc 1.07.1"), ("--vers", "bc 1.07.1")] {
		let run = Bc::new(&[option]).feed("");
		assert!(run.out.starts_with(start) && run.code == 0, "{option}: {}", run.out);
	}
	let run = Bc::new(&["-x"]).feed("1\n");
	assert_eq!((run.out.as_str(), run.code), ("", 1));
	assert!(run.err.starts_with("bc: invalid option -- 'x'"), "{}", run.err);
}
