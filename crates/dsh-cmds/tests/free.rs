//! `free` as people and scripts use it, through the compiled binary, with the memory
//! that the computer has. Messages were taken from procps-ng 4.0.8. The layout has
//! tests of its own in `src/cmds/free/tests.rs`.

mod common;

use std::time::Instant;

use common::{Bench, Run};

fn free(args: &[&str]) -> Run {
	Bench::new(&[], &[]).run("free", args, b"")
}

#[test]
fn tells_numbers_that_fit_together() {
	let output = free(&["-bltv"]).output();
	let rows: Vec<(&str, Vec<u64>)> = output
		.lines()
		.skip(1)
		.map(|line| {
			let (name, numbers) = line.split_once(':').unwrap();
			(name, numbers.split_whitespace().map(|number| number.parse().unwrap_or_default()).collect())
		})
		.collect();
	let names: Vec<_> = rows.iter().map(|row| row.0).collect();
	assert_eq!(names, ["Mem", "Low", "High", "Swap", "Total", "Comm"]);
	let [memory, low, high, swap, total, committed] = [0, 1, 2, 3, 4, 5].map(|at| &rows[at].1);
	let &[all, used, unused, _, _, available] = &memory[..] else { panic!("{output}") };
	assert!(all > 1 << 28 && unused <= all && available <= all && used + available == all, "{output}");
	assert_eq!(low[0] + high[0], all, "{output}");
	assert_eq!([total[0], total[1], total[2]], [all + swap[0], used + swap[1], unused + swap[2]], "{output}");
	assert!(cfg!(target_os = "macos") || committed[0] > 0 && committed[1] > 0, "{output}");
}

#[test]
fn repeats_as_often_as_told() {
	let started = Instant::now();
	let run = free(&["-s", "0.2", "-c", "3"]).output();
	assert!((400..5000).contains(&started.elapsed().as_millis()));
	assert_eq!(run.matches("Mem:").count(), 3);
	assert_eq!(run.matches("\n\n").count(), 2);
	// Lines stay together.
	let run = free(&["-L", "-s", "0,01", "-c", "2"]).output();
	assert_eq!((run.lines().count(), run.matches("\n\n").count()), (2, 0));
}

#[test]
fn refuses_a_wrong_command_line() {
	let help = free(&["--help"]).output();
	for (args, message) in [
		(&["-b", "-k"][..], "Multiple unit options don't make sense."),
		(&["-c", "x"], "failed to parse count argument: 'x'"),
		(&["-c", "0"], "failed to parse count argument: '0': Numerical result out of range"),
		(&["-s", "0"], "seconds argument `0' is not positive number"),
		(&["-s", "1x"], "seconds argument failed: '1x': Invalid argument"),
	] {
		let run = free(args);
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", format!("free: {message}\n")), "{args:?}");
	}
	for (args, message) in [
		(&["-x"][..], "free: invalid option -- 'x'\n"),
		(&["--t"], "free: option '--t' is ambiguous; possibilities: '--tera' '--tebi' '--total'\n"),
		(&["extra"], ""),
	] {
		let run = free(args);
		assert_eq!((run.code, run.out.as_str(), run.err), (1, "", format!("{message}{help}")), "{args:?}");
	}
	assert!(free(&["-V"]).output().starts_with("free from procps-ng "));
}
