//! End-to-end CLI dispatch tests against the compiled `dsh-cmds` binary.

use std::io::Write;
use std::process::{Command, Stdio};

fn bin() -> &'static str {
	env!("CARGO_BIN_EXE_dsh-cmds")
}

fn run_cli(args: &[&str], stdin_data: &[u8]) -> (i32, Vec<u8>, String) {
	let mut child = Command::new(bin())
		.args(args)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::piped())
		.spawn()
		.expect("spawn dsh-cmds");
	if !stdin_data.is_empty() {
		child
			.stdin
			.as_mut()
			.unwrap()
			.write_all(stdin_data)
			.expect("write stdin");
	}
	let out = child.wait_with_output().expect("wait dsh-cmds");
	(
		out.status.code().unwrap_or(-1),
		out.stdout,
		String::from_utf8_lossy(&out.stderr).into_owned(),
	)
}

#[test]
fn list_outputs_all_18_commands() {
	let (code, stdout, stderr) = run_cli(&["--list"], b"");
	assert_eq!(code, 0, "stderr: {stderr}");
	let list: Vec<&str> = std::str::from_utf8(&stdout).unwrap().lines().collect();
	assert_eq!(list.len(), 18, "got: {list:?}");
	for expected in [
		"bc", "envsubst", "free", "gunzip", "gzip", "hd", "hexdump", "rev", "tree", "unxz",
		"unzstd", "uuidgen", "xz", "xzcat", "zcat", "zip", "zstd", "zstdcat",
	] {
		assert!(list.contains(&expected), "missing {expected} in {list:?}");
	}
}

#[test]
fn version_and_unknown_command() {
	let (code, stdout, _) = run_cli(&["--version"], b"");
	assert_eq!(code, 0);
	assert!(std::str::from_utf8(&stdout).unwrap().starts_with("dsh-cmds "));

	let (code, _, stderr) = run_cli(&["nonexistent-cmd"], b"");
	assert_eq!(code, 127);
	assert!(stderr.contains("unknown command"), "stderr: {stderr}");
}

#[test]
fn subcommand_pipes_and_roundtrips() {
	let (code, out, err) = run_cli(&["bc"], b"6 * 7\n");
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(std::str::from_utf8(&out).unwrap(), "42\n");

	let (code, out, err) = run_cli(&["rev"], b"abc\n123\n");
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(std::str::from_utf8(&out).unwrap(), "cba\n321\n");

	let (code, out, err) = run_cli(&["hd"], b"AB");
	assert_eq!(code, 0, "stderr: {err}");
	let text = std::str::from_utf8(&out).unwrap();
	assert!(text.contains("41 42") && text.contains("|AB|"), "{text}");

	let (code, out, err) = run_cli(&["uuidgen"], b"");
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(std::str::from_utf8(&out).unwrap().trim().len(), 36);

	let (code, out, err) = run_cli(&["free", "-h"], b"");
	assert_eq!(code, 0, "stderr: {err}");
	assert!(std::str::from_utf8(&out).unwrap().contains("Mem:"));

	let (code, gz, err) = run_cli(&["gzip", "-c"], b"hello-gz\n");
	assert_eq!(code, 0, "stderr: {err}");
	let (code, plain, err) = run_cli(&["zcat"], &gz);
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(plain, b"hello-gz\n");

	let (code, zst, err) = run_cli(&["zstd", "-q"], b"hello-zst\n");
	assert_eq!(code, 0, "stderr: {err}");
	let (code, plain, err) = run_cli(&["zstdcat"], &zst);
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(plain, b"hello-zst\n");

	let (code, xzd, err) = run_cli(&["xz", "-q"], b"hello-xz\n");
	assert_eq!(code, 0, "stderr: {err}");
	let (code, plain, err) = run_cli(&["xzcat"], &xzd);
	assert_eq!(code, 0, "stderr: {err}");
	assert_eq!(plain, b"hello-xz\n");
}

#[test]
fn a_leading_dash_is_an_option_unless_it_stands_alone_or_follows_a_double_dash() {
	let dir = tempfile::tempdir().unwrap();
	std::fs::write(dir.path().join("-Z"), b"ab\n").unwrap();
	let (code, _, err) = run_cli(&["rev", "-Z"], b"");
	assert_ne!(code, 0);
	assert!(err.contains("unexpected argument '-Z'"), "{err}");

	let (code, from_stdin, err) = run_cli(&["rev", "-"], b"ab\n");
	assert_eq!((code, from_stdin.as_slice()), (0, &b"ba\n"[..]), "{err}");

	let out = Command::new(bin()).args(["rev", "--", "-Z"]).current_dir(dir.path()).output().unwrap();
	assert_eq!(out.stdout, from_stdin);
}
