//! `gzip`, `zstd` and `xz` as scripts use them, through the compiled binary.

use std::{
	fs,
	io::Write,
	path::Path,
	process::{Command, Output, Stdio},
};

use tempfile::TempDir;

struct Run {
	code: i32,
	out: Vec<u8>,
	err: String,
}

/// A directory to run commands in.
struct Shell {
	dir: TempDir,
}

impl Shell {
	fn new() -> Self {
		Self { dir: tempfile::tempdir().unwrap() }
	}

	fn command(&self, line: &[&str]) -> Command {
		let mut command = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"));
		command.args(line).current_dir(self.dir.path()).env_remove("GZIP").env("TZ", "UTC0");
		command
	}

	fn finish(output: Output) -> Run {
		Run {
			code: output.status.code().unwrap_or(-1),
			out: output.stdout,
			err: String::from_utf8_lossy(&output.stderr).replace('\r', ""),
		}
	}

	fn feed(&self, line: &[&str], input: &[u8]) -> Run {
		let mut child =
			self.command(line).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
		let mut stdin = child.stdin.take().unwrap();
		let input = input.to_vec();
		let writer = std::thread::spawn(move || stdin.write_all(&input));
		let output = child.wait_with_output().unwrap();
		// A command may well stop before it read everything.
		let _ = writer.join().unwrap();
		Self::finish(output)
	}

	fn run(&self, line: &[&str]) -> Run {
		self.feed(line, b"")
	}

	/// Runs it, expects success, and gives back what it wrote.
	fn output(&self, line: &[&str], input: &[u8]) -> Vec<u8> {
		let run = self.feed(line, input);
		assert_eq!(run.code, 0, "{line:?}: {}", run.err);
		run.out
	}

	fn write(&self, name: &str, bytes: impl AsRef<[u8]>) {
		fs::write(self.dir.path().join(name), bytes).unwrap();
	}

	fn read(&self, name: &str) -> Vec<u8> {
		fs::read(self.dir.path().join(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
	}

	fn files(&self) -> Vec<String> {
		let mut names: Vec<_> =
			fs::read_dir(self.dir.path()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
		names.sort();
		names
	}
}

fn numbers(count: usize) -> Vec<u8> {
	(1..=count).flat_map(|number| format!("{number}\n").into_bytes()).collect()
}

const FAMILIES: [(&str, &str, &str, &str); 3] =
	[("gzip", "gunzip", "zcat", ".gz"), ("zstd", "unzstd", "zstdcat", ".zst"), ("xz", "unxz", "xzcat", ".xz")];

#[test]
fn every_format_round_trips_through_files_and_pipes() {
	let text = numbers(20_000);
	for (compress, decompress, cat, suffix) in FAMILIES {
		let shell = Shell::new();
		shell.write("数字.txt", &text);
		let packed = format!("数字.txt{suffix}");
		shell.output(&[compress, "-k", "-q", "数字.txt"], b"");
		assert_eq!(shell.files(), ["数字.txt", &packed], "{compress}");
		assert!(shell.read(&packed).len() < text.len() / 2, "{compress}");

		assert_eq!(shell.output(&[cat, &packed], b""), text, "{cat}");
		assert_eq!(shell.output(&[compress, "-t", "-q", &packed], b""), b"", "{compress} -t");
		fs::remove_file(shell.dir.path().join("数字.txt")).unwrap();
		shell.output(&[decompress, "-q", &packed], b"");
		assert_eq!(shell.read("数字.txt"), text, "{decompress}");

		let piped = shell.output(&[compress, "-c"], &text);
		assert_eq!(shell.output(&[compress, "-dc"], &piped), text, "{compress} through pipes");
		assert_eq!(shell.output(&[compress, "-dc", "-"], &piped), text, "{compress} -dc -");
		let twice = [piped.clone(), piped].concat();
		assert_eq!(shell.output(&[cat], &twice), [text.clone(), text.clone()].concat(), "{cat} of two in a row");
	}
}

#[test]
fn cat_does_not_care_about_the_suffix() {
	for (compress, _, cat, _) in FAMILIES {
		let shell = Shell::new();
		let packed = shell.output(&[compress, "-c"], b"hello\n");
		for name in ["log.zstd", "no-suffix", "backup.old"] {
			shell.write(name, &packed);
			assert_eq!(shell.output(&[cat, name], b""), b"hello\n", "{cat} {name}");
		}
	}
}

#[test]
fn testing_and_listing_standard_input_does_not_write_the_data() {
	for (compress, ..) in FAMILIES {
		let shell = Shell::new();
		let packed = shell.output(&[compress, "-c"], b"hello\n");
		assert_eq!(shell.output(&[compress, "-t"], &packed), b"", "{compress} -t");
		let cut = shell.feed(&[compress, "-t"], &packed[..packed.len() - 3]);
		assert_ne!(cut.code, 0, "{compress} -t of half a file");
		assert!(cut.out.is_empty(), "{compress} -t of half a file");
	}
}

/// The reader takes one line of much more than a pipe holds and goes away.
#[test]
fn a_reader_that_goes_away_is_no_error_worth_a_message() {
	for (compress, _, cat, _) in FAMILIES {
		let shell = Shell::new();
		let packed = shell.output(&[compress, "-c"], &numbers(400_000));
		shell.write("packed", packed);
		let mut child =
			shell.command(&[cat, "packed"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
		let mut start = [0; 2];
		std::io::Read::read_exact(child.stdout.as_mut().unwrap(), &mut start).unwrap();
		drop(child.stdout.take());
		let run = Shell::finish(child.wait_with_output().unwrap());
		assert_eq!(&start, b"1\n", "{cat}");
		assert_eq!(run.err, "", "{cat}");
	}
}

#[test]
fn options_of_the_official_command_lines_are_there() {
	let text = numbers(5_000);
	let shell = Shell::new();
	shell.write("in", &text);
	for line in [
		&["zstd", "-T0", "-c", "in"][..],
		&["zstd", "-19", "--long=27", "--check", "-c", "in"],
		&["zstd", "--ultra", "-22", "-qc", "in"],
		&["zstd", "--rsyncable", "--stdout", "in"],
	] {
		assert_eq!(shell.output(&["zstd", "-dc"], &shell.output(line, b"")), text, "{line:?}");
	}
	for line in [
		&["xz", "-T2", "-c", "in"][..],
		&["xz", "-9e", "--check=sha256", "--to-stdout", "in"],
		&["xz", "--format=lzma", "-c", "in"],
		&["xz", "--x86", "--lzma2=preset=1,dict=64KiB", "-c", "in"],
	] {
		assert_eq!(shell.output(&["xz", "--decompress", "-c"], &shell.output(line, b"")), text, "{line:?}");
	}
	// Formats across the tools, as the usual Linux packages are built.
	for format in ["gzip", "xz", "lzma"] {
		let packed = shell.output(&["zstd", &format!("--format={format}"), "-qc", "in"], b"");
		let reader = if format == "gzip" { "zcat" } else { "xzcat" };
		assert_eq!(shell.output(&[reader], &packed), text, "{format}");
		assert_eq!(shell.output(&["zstdcat"], &packed), text, "{format}");
	}
	shell.output(&["zstd", "-q", "in", "-o", "out.zst"], b"");
	let listed = String::from_utf8(shell.output(&["zstd", "-l", "out.zst"], b"")).unwrap();
	assert!(listed.contains("XXH64"), "{listed}");
}

#[test]
fn lines_end_as_on_linux() {
	let shell = Shell::new();
	shell.write("a", "text");
	for (compress, _, _, suffix) in FAMILIES {
		shell.output(&[compress, "-k", "-q", "a"], b"");
		for line in [&[compress, "-l", &format!("a{suffix}")][..], &[compress, "--help"], &[compress, "-d", "none"]] {
			let mut child = shell.command(line);
			let output = child.stdin(Stdio::null()).output().unwrap();
			let written = [output.stdout, output.stderr].concat();
			assert!(written.contains(&b'\n') && !written.contains(&b'\r'), "{line:?}");
		}
	}
}

/// Two inputs with one output would leave only the last, and `--rm` nothing else.
#[test]
fn zstd_trains_and_uses_a_dictionary() {
	let shell = Shell::new();
	let names: Vec<_> = (0..300).map(|number| format!("s{number}")).collect();
	for (number, name) in names.iter().enumerate() {
		shell.write(name, format!("{{\"id\":{number},\"kind\":\"message\",\"author\":\"user{}\",\"text\":\"fixed words\"}}", number * 7 % 90));
	}
	let samples: Vec<_> = names.iter().map(String::as_str).collect();
	shell.output(&[&["zstd", "-q", "--train", "--maxdict=2048", "-o", "dict"], &samples[..]].concat(), b"");
	let packed = shell.output(&["zstd", "-qc", "-D", "dict", "s7"], b"");
	assert!(packed.len() < shell.output(&["zstd", "-qc", "s7"], b"").len());
	assert_eq!(shell.output(&["zstd", "-qdc", "-D", "dict"], &packed), shell.read("s7"));
	assert_ne!(shell.feed(&["zstd", "-qdc"], &packed).code, 0);
}

#[test]
fn gzip_writes_the_same_bytes_for_the_same_input() {
	let shell = Shell::new();
	for (option, extra) in [("-1", 4), ("-6", 0), ("-9", 2)] {
		// No name and no time for data from a pipe, Unix as the system.
		let start = [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, extra, 3];
		assert_eq!(shell.output(&["gzip", option], b"text")[..10], start, "{option}");
	}
	shell.write("named", "text");
	let time = filetime::FileTime::from_unix_time(0x0102_0304, 0);
	filetime::set_file_mtime(shell.dir.path().join("named"), time).unwrap();
	let start = [&[0x1f, 0x8b, 8, 8, 4, 3, 2, 1, 0, 3][..], b"named\0"].concat();
	assert_eq!(shell.output(&["gzip", "-c", "named"], b"")[..start.len()], start);
	assert_eq!(shell.output(&["gzip", "-nc", "named"], b""), shell.output(&["gzip"], b"text"));
}

#[test]
fn gzip_restores_name_and_time_only_when_asked() {
	let shell = Shell::new();
	shell.write("first", "text");
	let time = filetime::FileTime::from_unix_time(1_000_000_000, 0);
	filetime::set_file_mtime(shell.dir.path().join("first"), time).unwrap();
	shell.output(&["gzip", "first"], b"");
	fs::rename(shell.dir.path().join("first.gz"), shell.dir.path().join("second.gz")).unwrap();
	shell.output(&["gunzip", "-k", "second.gz"], b"");
	assert_eq!(shell.files(), ["second", "second.gz"]);
	shell.output(&["gunzip", "-N", "second.gz"], b"");
	assert_eq!(shell.files(), ["first", "second"]);
	let restored = fs::metadata(shell.dir.path().join("first")).unwrap();
	assert_eq!(filetime::FileTime::from_last_modification_time(&restored), time);
}

/// A stored name must not lead out of the directory.
#[test]
fn gzip_ignores_directories_in_a_stored_name() {
	let shell = Shell::new();
	fs::create_dir(shell.dir.path().join("sub")).unwrap();
	for (stored, expected) in [("../../evil", "evil"), ("/etc/evil", "evil"), ("..", "x"), ("a/", "x")] {
		let mut data = vec![0x1f, 0x8b, 8, 8, 0, 0, 0, 0, 0, 3];
		data.extend(stored.as_bytes());
		data.push(0);
		data.extend(&shell.output(&["gzip"], b"text")[10..]);
		shell.write("sub/x.gz", data);
		shell.output(&["gzip", "-dNf", "sub/x.gz"], b"");
		assert_eq!(shell.read(&format!("sub/{expected}")), b"text", "{stored}");
		assert_eq!(shell.files(), ["sub"], "{stored}");
	}
}

#[test]
fn gzip_says_what_is_wrong_and_leaves_no_output() {
	let good = Shell::new().output(&["gzip"], b"some text, some text");
	let end = good.len();
	let changed = |at: usize| {
		let mut data = good.clone();
		data[at] ^= 0x55;
		data
	};
	let cases: [(&str, Vec<u8>, i32, &str); 9] = [
		("cut short", good[..end - 9].to_vec(), 1, "unexpected end of file"),
		("cut in the header", good[..5].to_vec(), 1, "unexpected end of file"),
		("empty", Vec::new(), 1, "unexpected end of file"),
		("other data", b"plain text".to_vec(), 1, "not in gzip format"),
		("wrong checksum", changed(end - 8), 1, "invalid compressed data--crc error"),
		("wrong length", changed(end - 4), 1, "invalid compressed data--length error"),
		("bad data", [&good[..10], &[7, 0, 0, 0]].concat(), 1, "invalid compressed data--format violated"),
		("unknown method", changed(2), 1, "unknown method"),
		("more behind it", [&good[..], b"junk"].concat(), 2, "decompression OK, trailing garbage ignored"),
	];
	for (what, data, code, message) in cases {
		let shell = Shell::new();
		shell.write("x.gz", data);
		let run = shell.run(&["gzip", "-dk", "x.gz"]);
		assert_eq!(run.code, code, "{what}: {}", run.err);
		assert!(run.err.contains(&format!("x.gz: {message}")), "{what}: {}", run.err);
		let expected = if code == 2 { &["x", "x.gz"][..] } else { &["x.gz"] };
		assert_eq!(shell.files(), expected, "{what}");
		assert_eq!(shell.run(&["gzip", "-t", "x.gz"]).code, code, "{what}, tested");
	}
	let padded = [&good[..], &[0; 600]].concat();
	assert_eq!(Shell::new().output(&["gzip", "-d"], &padded), b"some text, some text");
}

#[test]
fn gzip_does_not_touch_what_it_should_leave_alone() {
	let shell = Shell::new();
	shell.write("a", "new");
	shell.write("a.gz", "old");
	fs::create_dir(shell.dir.path().join("dir")).unwrap();
	for (line, code, message) in [
		(&["gzip", "a"][..], 2, "a.gz already exists;\tnot overwritten"),
		(&["gzip", "a.gz"], 0, "already has .gz suffix -- unchanged"),
		(&["gzip", "-d", "a"], 2, "a: unknown suffix -- ignored"),
		(&["gzip", "dir"], 2, "dir is a directory -- ignored"),
		(&["gzip", "none"], 1, "none: No such file or directory"),
		(&["gzip", "-S", "", "a"], 1, "invalid suffix ''"),
		(&["gzip", "--frobnicate"], 1, "unrecognized option '--frobnicate'"),
		(&["gzip", "--f", "a"], 1, "option '--f' is ambiguous"),
	] {
		let run = shell.run(line);
		assert_eq!(run.code, code, "{line:?}: {}", run.err);
		assert!(run.err.contains(message), "{line:?}: {}", run.err);
	}
	assert_eq!((shell.read("a"), shell.read("a.gz")), (b"new".to_vec(), b"old".to_vec()));

	let asked = shell.feed(&["gzip", "---presume-input-tty", "a"], b"n\n");
	assert_eq!((asked.code, shell.read("a.gz")), (2, b"old".to_vec()));
	assert_eq!(shell.feed(&["gzip", "---presume-input-tty", "a"], b"y\n").code, 0);
	assert_eq!(shell.output(&["zcat", "a"], b""), b"new");
}

#[test]
fn gzip_takes_names_options_and_directories_as_gnu_does() {
	let shell = Shell::new();
	fs::create_dir(shell.dir.path().join("d")).unwrap();
	shell.write("d/one", "1");
	shell.write("d/two.gz", shell.output(&["gzip"], b"2"));
	shell.output(&["gzip", "-r", "d"], b"");
	assert!(shell.dir.path().join("d/one.gz").exists());
	shell.output(&["gzip", "--decomp", "--recursive", "d"], b"");
	assert_eq!((shell.read("d/one"), shell.read("d/two")), (b"1".to_vec(), b"2".to_vec()));

	for (packed, plain) in [("a.tgz", "a.tar"), ("b.GZ", "b"), ("c-gz", "c"), ("e.taz", "e.tar"), ("f_z", "f")] {
		shell.write(packed, shell.output(&["gzip"], b"x"));
		shell.output(&["gunzip", packed], b"");
		assert_eq!(shell.read(plain), b"x", "{packed}");
	}
	shell.write("g", "x");
	shell.output(&["gzip", "g", "-S.own", "--best"], b"");
	assert_eq!(shell.output(&["gzip", "-dc", "g.own"], b""), b"x");

	// `-f` with `-c` is `cat` for everything that is not compressed.
	let mixed = [shell.output(&["gzip"], b"one\n"), b"two\n".to_vec()].concat();
	assert_eq!(shell.output(&["gzip", "-cdf"], &mixed), b"one\ntwo\n");
	assert_eq!(shell.output(&["zcat", "-f"], b""), b"");
}

#[test]
fn gzip_lists_what_the_whole_file_holds() {
	let shell = Shell::new();
	let one = shell.output(&["gzip"], &numbers(1_000));
	shell.write("a.gz", &one);
	shell.write("b.gz", [&one[..], &one].concat());
	let listed = String::from_utf8(shell.output(&["gzip", "-lv", "a.gz", "b.gz"], b"")).unwrap();
	let rows: Vec<Vec<&str>> = listed.lines().map(|line| line.split_whitespace().collect()).collect();
	let end = |row: &[&str]| row[row.len() - 4..].join(" ");
	assert_eq!(rows.len(), 4, "{listed}");
	assert_eq!(rows[1][..2], ["defla", "8dc4565d"], "{listed}");
	assert!(end(&rows[1]).contains("3893 ") && end(&rows[1]).ends_with(" a"), "{listed}");
	assert!(end(&rows[2]).contains("7786 ") && end(&rows[2]).ends_with(" b"), "{listed}");
	assert!(end(&rows[3]).contains("11679 ") && end(&rows[3]).ends_with(" (totals)"), "{listed}");
	assert_eq!(shell.run(&["gzip", "-l", "none.gz"]).code, 1);
}

#[test]
fn a_small_change_changes_little_of_rsyncable_output() {
	let shell = Shell::new();
	let mut text = numbers(60_000);
	let before = shell.output(&["gzip", "--rsyncable"], &text);
	assert_eq!(shell.output(&["gzip", "-d"], &before), text);
	text.splice(1_000..1_000, *b"something new");
	let after = shell.output(&["gzip", "--rsyncable"], &text);
	let same = before.iter().rev().zip(after.iter().rev()).skip(8).take_while(|(a, b)| a == b).count();
	assert!(same > before.len() / 2, "{same} of {}", before.len());
}

/// Bits put together the way the old formats have them, highest first.
#[derive(Default)]
struct Bits(Vec<bool>);

impl Bits {
	fn put(&mut self, value: usize, count: usize) {
		self.0.extend((0..count).rev().map(|bit| value >> bit & 1 == 1));
	}

	fn bytes(&self) -> Vec<u8> {
		self.0.chunks(8).map(|byte| byte.iter().enumerate().fold(0, |value, (at, bit)| value | u8::from(*bit) << (7 - at))).collect()
	}
}

/// `compress -H`: nine bits for each character and length, but eight for the last
/// two, because the codes have to use up all there are.
fn lzh() -> (Vec<u8>, Vec<u8>) {
	let mut bits = Bits::default();
	let code = |symbol: usize| symbol + 4;
	bits.put(6, 16);
	// The lengths of the lengths: one bit for "eight" and "nine", symbols 10 and 11.
	bits.put(12, 5);
	for symbol in 0..12 {
		bits.put(usize::from(symbol >= 10), 3);
		if symbol == 2 {
			bits.put(0, 2);
		}
	}
	bits.put(510, 9);
	for symbol in 0..510 {
		bits.put(usize::from(symbol < 508), 1);
	}
	// The distances: all of the 14 have to share the code space, so 2 get 3 bits.
	bits.put(14, 4);
	for symbol in 0..14 {
		bits.put(if symbol < 2 { 3 } else { 4 }, 3);
	}
	for character in *b"abc" {
		bits.put(code(usize::from(character)), 9);
	}
	// Six characters from three back: length symbol 256 + 3, distance 2 is 2 + one bit.
	bits.put(code(256 + 3), 9);
	bits.put(4, 4);
	bits.put(0, 1);
	bits.put(code(usize::from(b'!')), 9);
	bits.put(code(usize::from(b'\n')), 9);
	bits.put(0, 16);
	([vec![0x1f, 0xa0], bits.bytes()].concat(), b"abcabcabc!\n".to_vec())
}

/// `pack`: `a` has one bit, `n` two, `b` and the end three.
fn packed() -> (Vec<u8>, Vec<u8>) {
	let mut bits = Bits::default();
	for (code, length) in [(0b000, 3), (1, 1), (0b01, 2), (1, 1), (0b01, 2), (1, 1), (0b001, 3)] {
		bits.put(code, length);
	}
	let header = [0x1f, 0x1e, 0, 0, 0, 6, 3, 1, 1, 0, b'a', b'n', b'b'];
	([header.to_vec(), bits.bytes()].concat(), b"banana".to_vec())
}

/// `compress`, with everything that is particular about it: codes that grow, the
/// filler after each change of width, and the table thrown away once.
fn compressed(text: &[u8], most_bits: usize) -> Vec<u8> {
	struct Codes {
		bytes: Vec<u8>,
		group: Vec<usize>,
		width: usize,
	}
	impl Codes {
		fn flush(&mut self, filled: bool) {
			let mut bytes = vec![0; if filled { self.width } else { (self.group.len() * self.width).div_ceil(8) }];
			for (at, code) in self.group.drain(..).enumerate() {
				for bit in (0..self.width).filter(|bit| code >> bit & 1 == 1) {
					let bit = at * self.width + bit;
					bytes[bit / 8] |= 1 << (bit % 8);
				}
			}
			self.bytes.extend(bytes);
		}

		fn put(&mut self, code: usize) {
			self.group.push(code);
			if self.group.len() == 8 {
				self.flush(true);
			}
		}

		fn set_width(&mut self, width: usize) {
			if !self.group.is_empty() {
				self.flush(true);
			}
			self.width = width;
		}
	}
	let mut codes = Codes { bytes: vec![0x1f, 0x9d, 0x80 | most_bits as u8], group: Vec::new(), width: 9 };
	let mut table = std::collections::HashMap::<(usize, u8), usize>::new();
	let (mut free, mut cleared) = (257, false);
	let mut current = usize::from(text[0]);
	for (at, byte) in text.iter().enumerate().skip(1) {
		if let Some(code) = table.get(&(current, *byte)) {
			current = *code;
			continue;
		}
		codes.put(current);
		// As the reader does, whose table is one entry behind.
		if free >= 1 << codes.width && codes.width < most_bits {
			codes.set_width(codes.width + 1);
		}
		if free < 1 << most_bits {
			table.insert((current, *byte), free);
			free += 1;
		} else if !cleared && at > text.len() / 2 {
			codes.put(256);
			codes.set_width(9);
			table.clear();
			(free, cleared) = (257, true);
		}
		current = usize::from(*byte);
	}
	codes.put(current);
	codes.flush(false);
	codes.bytes
}

fn zip_entry(method: u8, sums_follow: bool, data: &[u8], text: &[u8]) -> Vec<u8> {
	let mut crc = flate2::Crc::new();
	crc.update(text);
	let sums = [crc.sum().to_le_bytes(), (data.len() as u32).to_le_bytes(), (text.len() as u32).to_le_bytes()].concat();
	let mut entry = b"PK\x03\x04\x14\0".to_vec();
	entry.extend([if sums_follow { 8 } else { 0 }, 0, method, 0, 0, 0, 0, 0]);
	entry.extend(if sums_follow { vec![0; 12] } else { sums.clone() });
	entry.extend([4, 0, 0, 0]);
	entry.extend(b"name");
	entry.extend(data);
	if sums_follow {
		entry.extend(b"PK\x07\x08");
		entry.extend(sums);
	}
	entry
}

#[test]
fn gzip_reads_the_older_formats() {
	let shell = Shell::new();
	let text = numbers(40_000);
	let deflated = shell.output(&["gzip"], &text);
	let deflated = &deflated[10..deflated.len() - 8];
	let (packed, banana) = packed();
	let (lzh, lzh_text) = lzh();
	for (what, data, expected) in [
		("pack", packed, &banana),
		("compress -H", lzh, &lzh_text),
		("compress", compressed(&text, 16), &text),
		("compress -b12, table thrown away", compressed(&text, 12), &text),
		("zip, deflated", zip_entry(8, false, deflated, &text), &text),
		("zip, sums behind the data", zip_entry(8, true, deflated, &text), &text),
		("zip, stored", zip_entry(0, false, &text, &text), &text),
	] {
		assert!(shell.output(&["zcat"], &data) == *expected, "{what}");
		let cut = shell.feed(&["zcat"], &data[..data.len() / 2]);
		// The oldest one has no length to miss anything by.
		assert!(cut.code == 1 || what.starts_with("compress"), "{what}, cut");
	}
	shell.write("old.Z", compressed(&text, 16));
	shell.output(&["gunzip", "old"], b"");
	assert!(shell.read("old") == text);

	let two = [zip_entry(0, false, b"1", b"1"), zip_entry(0, false, b"2", b"2")].concat();
	let run = shell.feed(&["zcat"], &two);
	assert_eq!((run.code, run.out), (2, b"1".to_vec()), "{}", run.err);
}

/// Nothing a file holds may end in a crash or never end.
#[test]
fn damaged_files_end_in_an_error_and_not_in_a_crash() {
	let shell = Shell::new();
	let text = numbers(3_000);
	let seeds = [packed().0, lzh().0, compressed(&text, 13), shell.output(&["gzip"], &text)];
	let mut state = 1_u32;
	let mut random = |below: usize| {
		state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
		(state >> 16) as usize % below
	};
	for (kind, seed) in seeds.iter().enumerate() {
		for round in 0..25 {
			let mut data = seed.clone();
			for _ in 0..1 + round % 4 {
				let at = 2 + random(data.len() - 2);
				data[at] = random(256) as u8;
			}
			let run = shell.feed(&["gzip", "-t"], &data);
			assert!((0..=2).contains(&run.code), "format {kind}, round {round}: {} {}", run.code, run.err);
			assert!(!run.err.contains("panicked"), "format {kind}, round {round}: {}", run.err);
		}
	}
}

#[test]
fn gzip_reads_only_levels_from_its_variable() {
	let shell = Shell::new();
	shell.write("a", "text");
	let run = |value: &str, line: &[&str]| Shell::finish(shell.command(line).env("GZIP", value).stdin(Stdio::null()).output().unwrap());
	assert_eq!(run("-9", &["gzip", "-c", "a"]).out[8], 2);
	assert_eq!(run("-d --suffix=x -c", &["gzip", "a"]).code, 0);
	assert_eq!(shell.files(), ["a.gz"]);
}

#[cfg(unix)]
#[test]
fn gzip_treats_links_and_permissions_as_on_linux() {
	use std::os::unix::fs::{PermissionsExt, symlink};
	let shell = Shell::new();
	let path = |name: &str| shell.dir.path().join(name);
	shell.write("a", "text");
	fs::set_permissions(path("a"), fs::Permissions::from_mode(0o640)).unwrap();
	symlink("a", path("link")).unwrap();
	assert_eq!(shell.run(&["gzip", "link"]).code, 1);
	assert_eq!(shell.output(&["zcat", "-f", "link"], b""), b"text");
	fs::hard_link(path("a"), path("b")).unwrap();
	assert_eq!(shell.run(&["gzip", "a"]).code, 2);
	fs::remove_file(path("b")).unwrap();
	shell.output(&["gzip", "a"], b"");
	assert_eq!(mode(&path("a.gz")), 0o640);
}

#[cfg(unix)]
fn mode(path: &Path) -> u32 {
	use std::os::unix::fs::PermissionsExt;
	fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[cfg(windows)]
#[test]
fn names_with_backslashes_and_long_paths_work() {
	let shell = Shell::new();
	let deep = format!("{0}\\{0}\\{0}", "d".repeat(90));
	fs::create_dir_all(Path::new(r"\\?\").join(shell.dir.path().join(&deep).to_str().unwrap())).unwrap();
	for (compress, decompress, _, suffix) in FAMILIES {
		let name = format!("{deep}\\文件 名");
		fs::write(Path::new(&format!(r"\\?\{}\{name}", shell.dir.path().display())), "text").unwrap();
		shell.output(&[compress, "-q", &name], b"");
		if compress == "zstd" {
			shell.output(&["zstd", "-qdf", &format!("{name}{suffix}")], b"");
		} else {
			shell.output(&[decompress, &format!("{name}{suffix}")], b"");
		}
	}
}
