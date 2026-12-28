//! Writes entries.

use std::{
	cell::Cell,
	fs::{self, File},
	io::{self, Read, Seek, Write},
	rc::Rc,
};

use flate2::{Compress, Compression, FlushCompress, Status};
use ::zip::{
	CompressionMethod, System, ZipWriter,
	result::ZipError,
	unstable::write::FileOptionsExt,
	write::{FileOptions, FullFileOptions, StreamWriter},
};

use super::{
	archive::{Reader, io_error},
	console::{Code, Console, Fault},
	line_ends::{Converted, is_binary},
	options::{Method, Options},
	source::{Kind, Source},
	tail::TailFile,
};

/// Files up to this size are read before anything is decided about them.
const AT_ONCE: u64 = 256 * 1024;
/// Files up to this size are compressed on trial. The library takes an entry
/// back only after a look at all others, which adds up when there are many.
const TINY: usize = 4096;
/// From here on sizes may not fit into the old format, compressed or not.
const LARGE: u64 = 0xf000_0000;

/// Where the output is, which the library does not tell.
enum Place {
	/// Can go back.
	File(TailFile),
	Stream(Rc<Cell<u64>>),
}

impl Place {
	fn position(&self) -> u64 {
		match self {
			Self::File(file) => file.position(),
			Self::Stream(written) => written.get(),
		}
	}
}

pub struct Counted<W> {
	inner: W,
	written: Rc<Cell<u64>>,
}

impl<W: Write> Write for Counted<W> {
	fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
		let count = self.inner.write(buf)?;
		self.written.set(self.written.get() + count as u64);
		Ok(count)
	}

	fn flush(&mut self) -> io::Result<()> {
		self.inner.flush()
	}
}

pub struct Packed {
	pub size: u64,
	pub packed: u64,
	pub method: Method,
	/// Reading the file did not fail on the way.
	pub is_whole: bool,
}

pub enum Trouble {
	/// The entry is left out, and the work goes on.
	Unreadable(io::Error),
	Fatal(Fault),
}

impl From<Fault> for Trouble {
	fn from(fault: Fault) -> Self {
		Self::Fatal(fault)
	}
}

pub struct Packer<'a, W: Write + Seek> {
	options: &'a Options,
	writer: ZipWriter<W>,
	place: Place,
	stdin: Box<dyn Read>,
	bytes_to_dot: u64,
	trial: Compress,
}

fn write_fault(error: ZipError) -> Fault {
	Fault::io(Code::Write, "was writing the archive", &io_error(error))
}

fn write_fault_io(error: io::Error) -> Fault {
	write_fault(error.into())
}

impl<'a> Packer<'a, TailFile> {
	/// Goes on at the position of `file`.
	pub fn into_file(options: &'a Options, file: File, stdin: Box<dyn Read>) -> Result<Self, Fault> {
		let file = TailFile::new(file).map_err(write_fault_io)?;
		Ok(Self::new(options, ZipWriter::new(file.clone()), Place::File(file), stdin))
	}
}

impl<'a, W: Write> Packer<'a, StreamWriter<Counted<W>>> {
	pub fn into_stream(options: &'a Options, stream: W, stdin: Box<dyn Read>) -> Self {
		let written = Rc::new(Cell::new(0));
		let counted = Counted { inner: stream, written: Rc::clone(&written) };
		Self::new(options, ZipWriter::new_stream(counted), Place::Stream(written), stdin)
	}
}

impl<'a, W: Write + Seek> Packer<'a, W> {
	fn new(options: &'a Options, writer: ZipWriter<W>, place: Place, stdin: Box<dyn Read>) -> Self {
		let level = options.level.map_or_else(Compression::default, |level| Compression::new(level.into()));
		let trial = Compress::new(level, false);
		Self { options, writer, place, stdin, bytes_to_dot: options.display.dot_size.unwrap_or(0), trial }
	}

	/// Whether deflate makes a tiny file smaller.
	fn gets_smaller(&mut self, bytes: &[u8]) -> bool {
		let mut room = [0; TINY];
		self.trial.reset();
		let room = &mut room[..bytes.len().saturating_sub(1)];
		matches!(self.trial.compress(bytes, room, FlushCompress::Finish), Ok(Status::StreamEnd))
	}

	pub fn finish(mut self, comment: Vec<u8>) -> Result<(), Fault> {
		self.writer
			.set_raw_comment(comment.into())
			.map_err(|_| Fault::new(Code::Comment, "the archive comment is too long"))?;
		self.writer.finish().map_err(write_fault)?.flush().map_err(write_fault_io)
	}

	/// Copies an entry of another archive.
	pub fn copy(&mut self, from: &mut Reader, index: usize) -> Result<(), Fault> {
		let entry = from.by_index_raw(index).map_err(write_fault)?;
		let about = format!("was copying {}", entry.name().unwrap_or_default());
		self.writer.raw_copy_file(entry).map_err(|error| Fault::io(Code::Write, about, &io_error(error)))
	}

	pub fn add(&mut self, name: &str, source: &Source, comment: &str, console: &mut Console) -> Result<Packed, Trouble> {
		match source.kind {
			Kind::Directory => {
				self.writer.add_directory(name, self.entry_options(source, Method::Store, comment)?).map_err(write_fault)?;
				Ok(Packed { size: 0, packed: 0, method: Method::Store, is_whole: true })
			},
			Kind::Link => {
				let target = fs::read_link(&source.path).map_err(Trouble::Unreadable)?.to_string_lossy().into_owned();
				let target = if cfg!(windows) { target.replace('\\', "/") } else { target };
				let size = target.len() as u64;
				let options = self.encrypted(self.entry_options(source, Method::Store, comment)?)?;
				self.writer.add_symlink(name, target, options).map_err(write_fault)?;
				Ok(Packed { size, packed: size, method: Method::Store, is_whole: true })
			},
			_ => self.add_contents(name, source, comment, console),
		}
	}

	fn entry_options(&self, source: &Source, method: Method, comment: &str) -> Result<FullFileOptions<'static, 'static>, Fault> {
		let too_much = |error: ZipError| Fault::io(Code::Write, "was describing a file", &io_error(error));
		let mut options: FullFileOptions<'static, 'static> = FileOptions::default()
			.last_modified_time(source.changed.dos.for_archive())
			.compression_method(match method {
				Method::Store => CompressionMethod::Stored,
				Method::Deflate => CompressionMethod::Deflated,
				Method::Bzip2 => CompressionMethod::Bzip2,
			})
			.compression_level(self.options.level.filter(|_| method != Method::Store).map(i64::from));
		options = if self.options.naming.dos {
			options.system(System::Dos).external_attributes(source.attributes())
		} else {
			options.system(System::Unix).external_attributes(source.mode() << 16 | source.attributes())
		};
		if self.options.extra_fields && source.kind != Kind::Stdin {
			let time = |seconds: Option<i64>| seconds.and_then(|seconds| u32::try_from(seconds).ok());
			if let Some(changed) = time(Some(source.changed.seconds)) {
				options = options.with_extended_timestamp(Some(changed), time(source.read_at()), None).map_err(too_much)?;
			}
			#[cfg(unix)]
			if let Some((user, group)) = source.owner() {
				let mut owner = vec![1, 4];
				owner.extend(user.to_le_bytes());
				owner.push(4);
				owner.extend(group.to_le_bytes());
				options.add_extra_field(0x7875, owner, false).map_err(too_much)?;
			}
		}
		Ok(if comment.is_empty() { options } else { options.with_file_comment(comment) })
	}

	fn encrypted<'k>(&self, options: FullFileOptions<'k, 'static>) -> Result<FullFileOptions<'k, 'static>, Fault>
	where
		'a: 'k,
	{
		let Some(password) = &self.options.password else {
			return Ok(options);
		};
		options.with_deprecated_encryption(password.as_bytes()).map_err(|error| Fault::arguments(error.to_string()))
	}

	fn add_contents(&mut self, name: &str, source: &Source, comment: &str, console: &mut Console) -> Result<Packed, Trouble> {
		let mut input: Box<dyn Read> = match source.kind {
			Kind::Stdin => std::mem::replace(&mut self.stdin, Box::new(io::empty())),
			_ => Box::new(File::open(&source.path).map_err(Trouble::Unreadable)?),
		};
		let mut start = Vec::new();
		input.by_ref().take(AT_ONCE).read_to_end(&mut start).map_err(Trouble::Unreadable)?;
		let is_whole = (start.len() as u64) < AT_ONCE;

		let line_ends = self.options.line_ends.filter(|_| {
			let binary = is_binary(&start);
			if binary {
				let option = if self.options.line_ends == Some(super::options::LineEnds::ToCrlf) { "-l" } else { "-ll" };
				console.warn(&format!("has binary so {option} ignored"));
			}
			!binary
		});
		let read = |input: Box<dyn Read>| match line_ends {
			Some(ends) => Box::new(Converted::new(input, ends)) as Box<dyn Read>,
			None => input,
		};
		let suffix_is_stored = || {
			let name = name.to_lowercase();
			self.options.stored_suffixes.iter().any(|suffix| name.ends_with(suffix))
		};
		let mut method = if start.is_empty() || suffix_is_stored() { Method::Store } else { self.options.method };
		let is_tiny = is_whole && start.len() <= TINY && line_ends.is_none() && matches!(self.place, Place::File(_));
		if method == Method::Deflate && is_tiny && !self.gets_smaller(&start) {
			method = Method::Store;
		}
		let large = self.options.zip64.unwrap_or_else(|| {
			let most = if line_ends.is_some() { 2 } else { 1 };
			!is_whole && source.size().is_none_or(|size| size.saturating_mul(most) >= LARGE)
		});

		let before = self.place.position();
		let options = self.entry_options(source, method, comment)?;
		let whole = is_whole.then(|| start.clone());
		let packed = self.write(name, options, method, large, &mut read(Box::new(io::Cursor::new(start).chain(input))), console)?;
		if method == Method::Store || packed.packed < packed.size || !packed.is_whole {
			return Ok(packed);
		}

		// It did not get any smaller, so store it, if it can be read again.
		let Place::File(file) = &self.place else {
			return Ok(packed);
		};
		let again: Box<dyn Read> = match whole {
			Some(whole) => Box::new(io::Cursor::new(whole)),
			None if source.kind == Kind::File => Box::new(File::open(&source.path).map_err(Trouble::Unreadable)?),
			None => return Ok(packed),
		};
		self.writer.abort_file().map_err(write_fault)?;
		file.cut(before).map_err(write_fault_io)?;
		let options = self.entry_options(source, Method::Store, comment)?;
		self.write(name, options, Method::Store, large, &mut read(again), console)
	}

	fn write(
		&mut self,
		name: &str,
		options: FullFileOptions<'static, 'static>,
		method: Method,
		large: bool,
		input: &mut dyn Read,
		console: &mut Console,
	) -> Result<Packed, Trouble> {
		let options = self.encrypted(options.large_file(large))?;
		self.writer.start_file(name, options).map_err(write_fault)?;
		let start = self.place.position();
		if !self.options.display.global_dots {
			self.bytes_to_dot = self.options.display.dot_size.unwrap_or(0);
		}
		let (mut size, mut is_whole) = (0, true);
		let mut buffer = vec![0; 64 * 1024];
		loop {
			let count = match input.read(&mut buffer) {
				Ok(0) => break,
				Ok(count) => count,
				Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
				Err(_) => {
					console.warn(&format!("could not read input file: {name}"));
					is_whole = false;
					break;
				},
			};
			self.writer.write_all(&buffer[..count]).map_err(write_fault_io)?;
			size += count as u64;
			self.show_dots(count as u64, console);
		}
		// Hiding an entry finishes the one that is being written, and no entry has this name.
		match self.writer.hide_file("") {
			Ok(()) | Err(ZipError::FileNotFound) => {},
			Err(error) => return Err(write_fault(error).into()),
		}
		let end = self.place.position();
		let has_descriptor = self.options.password.is_some() || matches!(self.place, Place::Stream(_));
		let descriptor = match (has_descriptor, large) {
			(false, _) => 0,
			(true, false) => 16,
			(true, true) => 24,
		};
		Ok(Packed { size, packed: end - start - descriptor, method, is_whole })
	}

	fn show_dots(&mut self, count: u64, console: &mut Console) {
		let Some(size) = self.options.display.dot_size else {
			return;
		};
		let mut count = count;
		while count >= self.bytes_to_dot {
			count -= self.bytes_to_dot;
			self.bytes_to_dot = size;
			console.part_on_screen(".");
		}
		self.bytes_to_dot -= count;
	}
}
