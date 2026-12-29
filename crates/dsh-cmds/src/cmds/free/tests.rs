//! The layout, with the same numbers each time. What is expected here was taken from
//! procps-ng 4.0.8, except in the test whose name starts with `unlike`.

use super::{
	memory::{Memory, Part},
	options::{self, Request},
	table,
};

const fn part(total: u64, free: u64) -> Part {
	Part { total: total << 10, used: (total - free) << 10, free: free << 10 }
}

const USUAL: Memory = Memory {
	total: 8_077_860 << 10,
	free: 1_695_216 << 10,
	available: 6_020_792 << 10,
	shared: 110_108 << 10,
	buffers: 673_720 << 10,
	cached: 4_116_456 << 10,
	swap: part(2_097_148, 2_000_000),
	low: part(8_077_860, 1_695_216),
	high: part(0, 0),
	commit_limit: 6_136_076 << 10,
	committed: 4_037_052 << 10,
};

fn free(memory: &Memory, args: &str) -> String {
	let args: Vec<String> = args.split_whitespace().map(str::to_owned).collect();
	match options::parse(&args) {
		Ok(Request::Show(options)) => format!("\n{}", table::render(memory, &options)),
		_ => panic!("{args:?}"),
	}
}

#[test]
fn shows_the_numbers_in_the_unit_that_is_asked_for() {
	for (args, expected) in [
		(
			"",
			"
               total        used        free      shared  buff/cache   available
Mem:         8077860     2057068     1695216      110108     4790176     6020792
Swap:        2097148       97148     2000000
",
		),
		(
			"-b",
			"
               total        used        free      shared  buff/cache   available
Mem:      8271728640  2106437632  1735901184   112750592  4905140224  6165291008
Swap:     2147479552    99479552  2048000000
",
		),
		(
			"--mega",
			"
               total        used        free      shared  buff/cache   available
Mem:            8271        2106        1735         112        4905        6165
Swap:           2147          99        2048
",
		),
		(
			"-h",
			"
               total        used        free      shared  buff/cache   available
Mem:           7.7Gi       2.0Gi       1.6Gi       107Mi       4.6Gi       5.7Gi
Swap:          2.0Gi        94Mi       1.9Gi
",
		),
		(
			"-h --si",
			"
               total        used        free      shared  buff/cache   available
Mem:            8.3G        2.1G        1.7G        112M        4.9G        6.2G
Swap:           2.1G         99M        2.0G
",
		),
	] {
		assert_eq!(free(&USUAL, args), expected, "{args}");
	}
	assert_eq!(free(&USUAL, "-m --si"), free(&USUAL, "--mega"));
	assert_eq!(free(&USUAL, "-m -h"), free(&USUAL, "-h"));
}

#[test]
fn adds_the_rows_and_columns_that_are_asked_for() {
	for (args, expected) in [
		(
			"-ltvw",
			"
               total        used        free      shared     buffers       cache   available
Mem:         8077860     2057068     1695216      110108      673720     4116456     6020792
Low:         8077860     6382644     1695216
High:              0           0           0
Swap:        2097148       97148     2000000
Total:      10175008     2154216     3695216
Comm:        6136076     4037052     2099024
",
		),
		(
			"-lh",
			"
               total        used        free      shared  buff/cache   available
Mem:           7.7Gi       2.0Gi       1.6Gi       107Mi       4.6Gi       5.7Gi
Low:           7.7Gi       6.1Gi       1.6Gi
High:             0B          0B          0B
Swap:          2.0Gi        94Mi       1.9Gi
",
		),
		("-L", "\nSwapUse       97148 CachUse     4790176  MemUse     2057068 MemFree     1695216 \n"),
		("-Lh -tv", "\nSwapUse        94Mi CachUse       4.6Gi  MemUse       2.0Gi MemFree       1.6Gi \n"),
	] {
		assert_eq!(free(&USUAL, args), expected, "{args}");
	}
}

#[test]
fn keeps_columns_apart_that_are_too_narrow() {
	let memory = Memory {
		total: 274_877_906_944 << 10,
		free: 1_125_899_906_842 << 10,
		available: 274_877_906_943 << 10,
		swap: part(109_951_162_777_600, 1),
		..USUAL
	};
	let expected = "
               total        used        free      shared  buff/cache   available
Mem:     274877906944           1 1125899906842      110108     4790176 274877906943
Swap:    109951162777600 109951162777599           1
";
	assert_eq!(free(&memory, ""), expected);
	let expected = "
               total        used        free      shared  buff/cache   available
Mem:           256Ti       1.0Ki       1.0Pi       107Mi       4.6Gi       255Ti
Swap:          100Pi        99Pi       1.0Ki
";
	assert_eq!(free(&memory, "-h"), expected);
}

/// The original shows 18014398506618060 here, where 4.0.4 had this number.
#[test]
fn unlike_the_original_shows_less_than_nothing_as_negative() {
	let memory = Memory { committed: 9_000_000 << 10, ..USUAL };
	for (args, expected) in [
		("-v", "Comm:        6136076     9000000    -2863924"),
		("-vh", "Comm:          5.9Gi       8.6Gi      -2.7Gi"),
	] {
		assert_eq!(free(&memory, args).lines().last(), Some(expected), "{args}");
	}
}
