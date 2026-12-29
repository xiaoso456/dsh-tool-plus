//! What the tests of several commands share: a directory with files, and the compiled
//! binary run in it.

use std::{
	fs,
	io::Write,
	process::{Command, Stdio},
	thread,
};

use tempfile::TempDir;

pub struct Run {
	pub code: i32,
	pub out: String,
	pub err: String,
}

pub struct Bench {
	pub dir: TempDir,
	variables: &'static [(&'static str, &'static str)],
}

impl Bench {
	/// The commands also find these variables in their environment.
	pub fn new(files: &[(&str, &[u8])], variables: &'static [(&'static str, &'static str)]) -> Self {
		let bench = Self { dir: tempfile::tempdir().unwrap(), variables };
		for (name, data) in files {
			fs::write(bench.dir.path().join(name), data).unwrap();
		}
		bench
	}

	pub fn run(&self, name: &str, args: &[&str], input: &[u8]) -> Run {
		let mut child = Command::new(env!("CARGO_BIN_EXE_dsh-cmds"))
			.arg(name)
			.args(args)
			.envs(self.variables.iter().copied())
			.current_dir(self.dir.path())
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::piped())
			.spawn()
			.expect("the program");
		let mut stdin = child.stdin.take().unwrap();
		let output = thread::scope(|scope| {
			// Nobody reads it in some cases.
			scope.spawn(move || drop(stdin.write_all(input)));
			child.wait_with_output().unwrap()
		});
		let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
		Run { code: output.status.code().unwrap_or(-1), out: text(&output.stdout), err: text(&output.stderr) }
	}
}

impl Run {
	/// What was printed, when nothing went wrong.
	#[track_caller]
	pub fn output(self) -> String {
		assert_eq!((self.code, self.err.as_str()), (0, ""));
		self.out
	}
}
