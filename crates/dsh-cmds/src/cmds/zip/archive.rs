//! The archive on disk: reading the old one, and putting the new one in its place.

use std::{
	fs::{self, File, OpenOptions},
	io::{self, BufReader, Read, Seek, SeekFrom},
	path::{Path, PathBuf},
};

use ::zip::{ZipArchive, result::ZipError};
use tempfile::NamedTempFile;

use super::{
	console::{Code, Console, Fault},
	moment::{DosTime, Moment, round_up},
};
use crate::files::other_links;

pub type Reader = ZipArchive<BufReader<File>>;

/// What the directory of an archive says about an entry.
pub struct Entry {
	pub index: usize,
	pub name: String,
	pub size: u64,
	pub packed: u64,
	pub dos: DosTime,
	/// The exact time, if the archive has it.
	pub seconds: Option<i64>,
	pub comment: String,
}

impl Entry {
	pub fn is_directory(&self) -> bool {
		self.name.ends_with('/')
	}

	/// The time that is held against dates on the command line.
	pub fn time(&self) -> DosTime {
		self.seconds.map_or(self.dos, |seconds| Moment::from_seconds(seconds).dos)
	}

	pub fn is_older_than(&self, file: &Moment) -> bool {
		self.seconds.map_or_else(|| self.dos < file.dos, |seconds| round_up(seconds) < file.seconds)
	}
}

pub struct Existing {
	pub reader: Reader,
	pub entries: Vec<Entry>,
	/// What stands before the archive in its file: a program that unpacks it.
	pub prefix: u64,
}

pub fn io_error(error: ZipError) -> io::Error {
	match error {
		ZipError::Io(error) => error,
		other => io::Error::other(other.to_string()),
	}
}

impl Existing {
	pub fn open(path: &str, console: &mut Console) -> Result<Option<Self>, Fault> {
		let file = match File::open(path) {
			Ok(file) => file,
			Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
			// Windows does not open directories.
			Err(_) if Path::new(path).is_dir() => return Err(Self::is_no_archive(path, console)),
			Err(error) => return Err(Fault::io(Code::Read, path, &error)),
		};
		let Ok(mut reader) = ZipArchive::new(BufReader::new(file)) else {
			return Err(Self::is_no_archive(path, console));
		};
		let mut entries = Vec::with_capacity(reader.len());
		let mut prefix = if reader.is_empty() { reader.offset() } else { u64::MAX };
		for index in 0..reader.len() {
			let entry = reader.by_index_raw(index).map_err(|error| Fault::new(Code::Format, format!("{path}: {error}")))?;
			let seconds = entry.extra_data_fields().find_map(|field| match field {
				::zip::extra_fields::ExtraField::ExtendedTimestamp(times) => times.mod_time(),
				_ => None,
			});
			prefix = prefix.min(entry.header_start());
			entries.push(Entry {
				index,
				name: entry.name().map_err(|error| Fault::new(Code::Format, format!("{path}: {error}")))?.into_owned(),
				size: entry.size(),
				packed: entry.compressed_size(),
				dos: entry.last_modified().map_or(DosTime::from_archive(::zip::DateTime::default()), DosTime::from_archive),
				seconds: seconds.map(|seconds| i64::from(seconds.cast_signed())),
				comment: entry.comment().to_owned(),
			});
		}
		Ok(Some(Self { reader, entries, prefix }))
	}

	fn is_no_archive(path: &str, console: &mut Console) -> Fault {
		console.warn("missing end signature--probably not a zip file (did you");
		console.warn("remember to use binary mode when you transferred it?)");
		console.warn("(if you are trying to read a damaged archive try -F)");
		Fault::new(Code::Format, path)
	}
}

/// A new archive that is not in its place yet.
pub struct Draft {
	file: NamedTempFile,
	target: PathBuf,
	shown: String,
	/// The archive that will be replaced.
	replaces: Option<fs::Metadata>,
}

impl Draft {
	/// Next to its place, or in `directory`.
	pub fn new(target: &str, directory: Option<&str>) -> Result<Self, Fault> {
		let cannot_create = |error: &io::Error| Fault::io(Code::Create, target, error);
		let place = Path::new(target);
		// Through a link, so that it goes on leading to the archive.
		let real = Some(place).filter(|place| place.is_symlink()).and_then(|place| fs::canonicalize(place).ok());
		let real = real.unwrap_or_else(|| place.to_owned());
		let replaces = match OpenOptions::new().write(true).open(&real) {
			Ok(file) => Some(file.metadata().map_err(|error| cannot_create(&error))?),
			Err(error) if error.kind() == io::ErrorKind::NotFound => None,
			Err(error) => return Err(cannot_create(&error)),
		};
		let beside = real.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
		let file = temporary_in(directory.map_or(beside, Path::new)).map_err(|error| match directory {
			Some(directory) => Fault::io(Code::Temporary, format!("{}/ziXXXXXX", directory.trim_end_matches('/')), &error),
			None => cannot_create(&error),
		})?;
		Ok(Self { file, target: real, shown: target.to_owned(), replaces })
	}

	pub fn file(&self) -> io::Result<File> {
		self.file.as_file().try_clone()
	}

	pub fn path(&self) -> &Path {
		self.file.path()
	}

	/// Copies what stands before the old archive.
	pub fn copy_prefix(&self, from: &mut Existing, path: &str) -> Result<(), Fault> {
		let copy = || -> io::Result<()> {
			let old = File::open(path)?;
			io::copy(&mut old.take(from.prefix), &mut self.file.as_file()).map(|_| ())
		};
		copy().map_err(|error| Fault::io(Code::Temporary, self.shown.clone(), &error))
	}

	pub fn publish(self) -> Result<(), Fault> {
		let failed = |error: &io::Error| Fault::io(Code::Create, "was replacing the original zip file", error);
		#[cfg(unix)]
		if let Some(old) = &self.replaces {
			use std::os::unix::fs::{MetadataExt, fchown};
			// Only root may do it for the files of others.
			let _ = fchown(self.file.as_file(), Some(old.uid()), Some(old.gid()));
			self.file.as_file().set_permissions(old.permissions()).map_err(|error| failed(&error))?;
		}
		if let Some(old) = &self.replaces {
			let mut place = OpenOptions::new().read(true).write(true).open(&self.target).map_err(|error| failed(&error))?;
			if other_links(&place, old) > 0 {
				// The other names have to lead to the new archive as well.
				let mut new = self.file.as_file();
				let copied = new.seek(SeekFrom::Start(0)).and_then(|_| io::copy(&mut new, &mut place));
				return copied.and_then(|length| place.set_len(length)).map_err(|error| failed(&error));
			}
		}
		let file = match self.file.persist(&self.target) {
			Ok(_) => return Ok(()),
			Err(error) if error.error.kind() == io::ErrorKind::CrossesDevices => error.file,
			Err(error) => return Err(failed(&error.error)),
		};
		let move_over = || -> io::Result<()> {
			let beside = self.target.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new("."));
			let copy = temporary_in(beside)?;
			io::copy(&mut File::open(file.path())?, &mut copy.as_file())?;
			copy.as_file().set_permissions(file.as_file().metadata()?.permissions())?;
			copy.persist(&self.target).map(|_| ()).map_err(|error| error.error)
		};
		move_over().map_err(|error| failed(&error))
	}
}

fn temporary_in(directory: &Path) -> io::Result<NamedTempFile> {
	let mut builder = tempfile::Builder::new();
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		// The umask takes away from these.
		builder.permissions(fs::Permissions::from_mode(0o666));
	}
	// The crate adds the random name to its errors, which tells nobody anything.
	builder.prefix("zi").tempfile_in(directory).map_err(|error| io::Error::from(error.kind()))
}

/// Unpacks everything into nothing. Says what is wrong with each bad entry.
pub fn verify(path: &Path, password: Option<&str>) -> io::Result<Vec<String>> {
	let mut archive = ZipArchive::new(BufReader::new(File::open(path)?)).map_err(io_error)?;
	let mut faults = Vec::new();
	for index in 0..archive.len() {
		let (name, encrypted) = {
			let entry = archive.by_index_raw(index).map_err(io_error)?;
			(entry.name().map_err(io_error)?.into_owned(), entry.encrypted())
		};
		let entry = match password.filter(|_| encrypted) {
			Some(password) => archive.by_index_decrypt(index, password.as_bytes()),
			None => archive.by_index(index),
		};
		let read = entry.map_err(io_error).and_then(|mut entry| io::copy(&mut entry, &mut io::sink()));
		if let Err(error) = read {
			faults.push(format!("{name:<22}  {error}"));
		}
	}
	Ok(faults)
}
