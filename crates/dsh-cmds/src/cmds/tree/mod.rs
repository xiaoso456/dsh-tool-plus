//! `tree`, with the options and the output of tree 2.3.2, the one on Linux.
//!
//! `options` reads the command line. `walk` goes through the directories, whose
//! files come from `disk` or from a text by way of `outline`; it leaves out what
//! `pattern` and `scope` say, and puts the rest in `order`. The writers in
//! `output` show each entry as soon as it is known.

mod charset;
mod columns;
mod disk;
mod entry;
mod help;
mod hyperlink;
mod names;
mod notes;
mod options;
mod order;
mod outline;
mod output;
mod palette;
mod pattern;
mod platform;
mod scope;
mod walk;

use std::{
	env,
	fs::File,
	io::{self, BufRead, BufReader, IsTerminal, Write},
	path::Path,
	thread,
};

use self::{
	charset::{Indent, Lines},
	columns::Columns,
	disk::Disk,
	entry::{Contents, Entry, Kind, Trouble},
	options::{Colors, Format, Input, Options, PAGE, Request},
	order::Key,
	outline::Outline,
	output::{Html, Json, Place, Report, Text, Totals, Writer, Xml},
	palette::Palette,
	walk::{Source, Walker},
};
use crate::host::{OutputStream, strerror};

/// For a command line that makes no sense.
const MISUSE: i32 = 1;
/// When something could not be read or written.
const FAILURE: i32 = 2;

/// Written at once when so many bytes have come together.
const BUFFER: usize = 1 << 16;

/// Enough for as many levels as a path can have. It is only taken when needed.
const STACK: usize = 128 << 20;

pub fn run(args: &[String]) -> i32 {
	let args = args.to_vec();
	// Every level of directories is a call within a call.
	let work = thread::Builder::new().stack_size(STACK).spawn(move || list_all(&args));
	match work.map(thread::JoinHandle::join) {
		Ok(Ok(code)) => code,
		Ok(Err(_)) => FAILURE,
		Err(error) => complain(&strerror(&error), FAILURE),
	}
}

fn list_all(args: &[String]) -> i32 {
	let options = match options::read(args) {
		Ok(Request::Work(options)) => *options,
		Ok(Request::Say(text)) => {
			let _ = OutputStream::Stdout.write_all(text.as_bytes());
			return 0;
		},
		Err(message) => return complain(&message, MISUSE),
	};
	if !options.rerun {
		return list(options, &mut Vec::new());
	}
	// A page for every directory where the levels end, and so on from there.
	let mut deeper = Vec::new();
	let mut code = list(options, &mut deeper);
	while let Some(folder) = deeper.pop() {
		let Ok(Request::Work(mut options)) = options::read(args) else { break };
		options.output = Some(Path::new(&folder).join(PAGE));
		options.operands = vec![folder];
		code = code.max(list(*options, &mut deeper));
	}
	code
}

fn complain(message: &str, code: i32) -> i32 {
	eprintln!("tree: {message}");
	code
}

fn list(options: Options, deeper: &mut Vec<String>) -> i32 {
	let out: Box<dyn Write> = match &options.output {
		Some(path) => match File::create(path) {
			Ok(file) => Box::new(file),
			Err(_) => return complain(&format!("invalid filename '{}'", path.display()), MISUSE),
		},
		None => Box::new(OutputStream::Stdout),
	};
	for file in &options.rules.ignores {
		if File::open(file).is_err() {
			return complain("Could not load gitignore file", MISUSE);
		}
	}
	if options.rules.notes.as_ref().is_some_and(|file| File::open(file).is_err()) {
		return complain("Could not load infofile", MISUSE);
	}
	match Listing::new(options, out, deeper).run() {
		Ok(code) => code,
		Err(error) => complain(&strerror(&error), FAILURE),
	}
}

struct Listing<'d> {
	operands: Vec<String>,
	choice: walk::Choice,
	rules: walk::Rules,
	order: order::Order,
	disk: Disk,
	input: Input,
	input_has_links: bool,
	located: bool,
	writer: Box<dyn Writer>,
	buffer: Vec<u8>,
	out: Box<dyn Write>,
	/// Someone may be watching.
	live: bool,
	report: Option<Report>,
	totals: Totals,
	/// Collects where to go on with `-R`.
	deeper: Option<&'d mut Vec<String>>,
	code: i32,
}

impl<'d> Listing<'d> {
	fn new(options: Options, out: Box<dyn Write>, deeper: &'d mut Vec<String>) -> Self {
		let colors = match options.colors {
			Colors::Always => true,
			Colors::Never => false,
			Colors::Automatic => wants_colors(options.output.is_none() && OutputStream::Stdout.is_terminal()),
		};
		let choice = options.choice;
		let disk = Disk {
			hidden: options.hidden,
			directories_only: choice.directories_only,
			stat: options.columns.any()
				|| options.classify
				|| colors || choice.sum
				|| choice.one_file_system
				|| matches!(options.order.key, Key::Size | Key::Modified | Key::Changed),
			identity: options.columns.inode || options.columns.device,
		};
		let report = options.report.then(|| Report {
			totals: Totals::default(),
			files: !choice.directories_only,
			bytes: choice.sum,
		});
		let located = options.rules.any() || options.hyperlinks.is_some();
		let columns = Columns::new(options.columns);
		let lines = |indent: Indent| Lines::new(&options.charset, indent);
		let usual = Indent::compressed(1).expect("the usual width");
		let writer: Box<dyn Writer> = match options.format {
			Format::Text => Box::new(Text {
				columns,
				columns_first: options.columns_first,
				names: options.names,
				lines: options.indent.map(lines),
				note_lines: lines(options.indent.unwrap_or(usual)),
				full_paths: options.full_paths,
				classify: options.classify,
				palette: colors.then(Palette::from_environment),
				hyperlinks: options.hyperlinks,
			}),
			Format::Html => Box::new(Html {
				page: options.page,
				columns,
				lines: options.indent.map(lines),
				charset: options.charset,
				full_paths: options.full_paths,
				colors,
				rerun: options.rerun,
			}),
			Format::Xml => Box::new(Xml::new(columns, options.full_paths, options.charset, options.indent)),
			Format::Json => Box::new(Json::new(columns, options.full_paths, options.indent)),
		};
		Self {
			operands: options.operands,
			choice,
			rules: options.rules,
			order: options.order,
			disk,
			input: options.input,
			input_has_links: options.input_has_links,
			located,
			writer,
			buffer: Vec::with_capacity(BUFFER),
			live: options.output.is_none() && io::stdout().is_terminal(),
			out,
			report,
			totals: Totals::default(),
			deeper: options.rerun.then_some(deeper),
			code: 0,
		}
	}

	fn run(mut self) -> io::Result<i32> {
		self.writer.begin(&mut self.buffer);
		let choice = std::mem::take(&mut self.choice);
		for (index, operand) in std::mem::take(&mut self.operands).into_iter().enumerate() {
			let mut root = self.disk.operand(operand.as_ref());
			let source = self.source(&root);
			if self.input != Input::Disk {
				// The size of the text says nothing about the tree in it.
				root.size = 0;
			}
			let mut walker = Walker::new(&choice, self.order, source, self.rules.sought);
			walker.start(&mut root, &self.rules, self.located)?;
			self.branch(&mut walker, root, &mut Vec::new(), index == 0)?;
		}
		if let Some(report) = &mut self.report {
			report.totals = std::mem::take(&mut self.totals);
		}
		self.writer.end(self.report.as_ref(), &mut self.buffer);
		self.flush()?;
		Ok(self.code)
	}

	/// Where the contents of an operand come from.
	fn source(&mut self, root: &Entry) -> Source {
		if self.input == Input::Disk {
			return Source::Disk(self.disk);
		}
		let text: Box<dyn BufRead> = if root.path == "." {
			Box::new(io::stdin().lock())
		} else {
			match File::open(&root.path) {
				Ok(file) => Box::new(BufReader::new(file)),
				Err(_) => Box::new(io::empty()),
			}
		};
		let outline = if self.input == Input::Paths {
			Outline::from_paths(text, root, self.input_has_links)
		} else {
			Outline::from_tabs(text, root, |orphan| {
				eprintln!("tree: Orphaned file [{}] on line {}, check tab depth in file.", orphan.name, orphan.line);
			})
		};
		let mut outline = outline.unwrap_or_default();
		outline.hidden = self.disk.hidden;
		Source::Outline(outline)
	}

	/// Show an entry and all below it. `more` tells for each level whether
	/// something follows.
	fn branch(&mut self, walker: &mut Walker, mut entry: Entry, more: &mut Vec<bool>, first: bool) -> io::Result<()> {
		walker.open(&mut entry);
		self.count(&entry);
		let at_end = walker.stops_at(&entry);
		if at_end && let Some(deeper) = &mut self.deeper {
			deeper.push(String::from_utf8_lossy(entry.path.as_encoded_bytes()).into_owned());
		}
		let absolute = walker.absolute(&entry);
		self.writer.enter(&entry, &Place { more, first, absolute, at_end }, &mut self.buffer);
		if self.live || self.buffer.len() >= BUFFER {
			self.flush()?;
		}
		let Contents::Listed(children) = std::mem::replace(&mut entry.contents, Contents::Unread) else { return Ok(()) };
		if children.is_empty() {
			return Ok(());
		}
		let count = children.len();
		for (index, child) in children.into_iter().enumerate() {
			more.push(index + 1 < count);
			self.branch(walker, child, more, index == 0)?;
			more.pop();
		}
		self.writer.leave(&entry, &Place { more, first, absolute: None, at_end }, &mut self.buffer);
		Ok(())
	}

	fn count(&mut self, entry: &Entry) {
		let exists = entry.nature.kind != Kind::Missing;
		let trouble = entry.trouble();
		if trouble == Some(Trouble::Unreadable) && (!exists || (self.input == Input::Disk && entry.leads_to_directory())) {
			self.code = FAILURE;
		}
		if entry.depth > 0 {
			if entry.leads_to_directory() {
				self.totals.directories += 1 + entry.condensed;
			} else {
				self.totals.files += 1;
			}
			return;
		}
		self.totals.bytes += entry.size;
		// An operand counts for what was found in it, or as a file that it is.
		if trouble == Some(Trouble::Unreadable) {
			self.totals.files += u64::from(exists);
		} else if trouble.is_some() || !entry.children().is_empty() {
			self.totals.directories += 1;
		}
	}

	fn flush(&mut self) -> io::Result<()> {
		self.out.write_all(&self.buffer)?;
		self.buffer.clear();
		self.out.flush()
	}
}

/// What to do if the command line does not say.
fn wants_colors(terminal: bool) -> bool {
	let set = |name| env::var_os(name).is_some_and(|value| !value.is_empty());
	let forced = set("CLICOLOR_FORCE") || (terminal && (set("CLICOLOR") || set("LS_COLORS") || set("TREE_COLORS")));
	forced && !set("NO_COLOR")
}
