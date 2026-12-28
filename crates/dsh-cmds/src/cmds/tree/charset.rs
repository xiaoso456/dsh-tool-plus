//! The characters that lines are drawn with.

/// The pieces of lines in one encoding.
struct Pieces {
	/// Switches a terminal to line drawing and back.
	on: &'static [u8],
	off: &'static [u8],
	down: &'static [u8],
	branch: &'static [u8],
	corner: &'static [u8],
	across: &'static [u8],
	/// What fills the space beside a line that goes down.
	space: &'static [u8],
	/// In front of comments: alone, and on the first, second, other and last line.
	braces: [&'static str; 5],
}

const ASCII: Pieces = Pieces {
	on: b"",
	off: b"",
	down: b"|",
	branch: b"|",
	corner: b"`",
	across: b"-",
	space: b" ",
	braces: ["["; 5],
};

const LATIN: Pieces = Pieces { corner: b"&middot;", ..ASCII };

const fn boxes(down: &'static [u8], branch: &'static [u8], corner: &'static [u8], across: &'static [u8]) -> Pieces {
	Pieces { down, branch, corner, across, ..ASCII }
}

/// Encodings by the names that they are known under.
const CHARSETS: &[(&[&str], Pieces)] = &[
	(&["ANSI"], Pieces { on: b"\x1b(0", off: b"\x1b(B", ..boxes(b"x", b"t", b"m", b"q") }),
	(
		&[
			"ISO-8859-1", "ISO-8859-1:1987", "ISO_8859-1", "latin1", "l1", "IBM819", "CP819", "csISOLatin1", "ISO-8859-3",
			"ISO_8859-3:1988", "ISO_8859-3", "latin3", "ls", "csISOLatin3", "ISO-8859-7", "ISO_8859-7:1987", "ISO_8859-7",
			"ELOT_928", "ECMA-118", "greek", "greek8", "csISOLatinGreek", "ISO-8859-8", "ISO_8859-8:1988", "iso-ir-138",
			"ISO_8859-8", "hebrew", "csISOLatinHebrew", "ISO-8859-9", "ISO_8859-9:1989", "iso-ir-148", "ISO_8859-9",
			"latin5", "l5", "csISOLatin5",
		],
		LATIN,
	),
	(&["Shift_JIS", "MS_Kanji", "csShiftJIS"], boxes(b"\x84\xa0", b"\x84\xa5", b"\x84\xa4", b"\x84\x9f")),
	(&["EUC-JP", "Extended_UNIX_Code_Packed_Format_for_Japanese", "csEUCPkdFmtJapanese"], boxes(b"\xa8\xa2", b"\xa8\xa7", b"\xa8\xa6", b"\xa8\xa1")),
	(&["EUC-KR", "csEUCKR"], boxes(b"\xa6\xa2", b"\xa6\xa7", b"\xa6\xa6", b"\xa6\xa1")),
	(
		&["ISO-2022-JP", "csISO2022JP", "ISO-2022-JP-2", "csISO2022JP2"],
		Pieces { off: b"\x1b(B", ..boxes(b"\x1b$B(\"", b"\x1b$B('", b"\x1b$B(&", b"\x1b$B(!") },
	),
	(
		&[
			"IBM437", "cp437", "437", "csPC8CodePage437", "IBM852", "cp852", "852", "csPCp852", "IBM863", "cp863", "863",
			"csIBM863", "IBM855", "cp855", "855", "csIBM855", "IBM865", "cp865", "865", "csIBM865", "IBM866", "cp866",
			"866", "csIBM866", "IBM850", "cp850", "850", "csPC850Multilingual", "IBM00858", "CCSID00858", "CP00858",
			"PC-Multilingual-850+euro", "IBM869", "cp869", "869", "cp-gr", "csIBM869",
		],
		boxes(b"\xb3", b"\xc3", b"\xc0", b"\xc4"),
	),
	(&["GB2312", "csGB2312"], boxes(b"\xa9\xa6", b"\xa9\xc0", b"\xa9\xb8", b"\xa9\xa4")),
	(
		&["UTF-8", "utf8"],
		Pieces {
			space: "\u{a0}".as_bytes(),
			braces: ["{", "\u{23a7}", "\u{23a8}", "\u{23aa}", "\u{23a9}"],
			..boxes("\u{2502}".as_bytes(), "\u{251c}".as_bytes(), "\u{2514}".as_bytes(), "\u{2500}".as_bytes())
		},
	),
	(&["Big5", "csBig5"], boxes(b"\xa2x", b"\xa2u", b"\xa2|", b"\xa2w")),
	(&["VISCII", "csVISCII"], ASCII),
	(&["KOI8-R", "csKOI8R", "KOI8-U"], boxes(b"\x81", b"\x86", b"\x84", b"\x80")),
	(
		&[
			"ISO-8859-1-Windows-3.1-Latin-1", "csWindows31Latin1", "ISO-8859-2-Windows-Latin-2", "csWindows31Latin2",
			"windows-1250", "windows-1251", "windows-1253", "windows-1254", "windows-1255", "windows-1256",
			"windows-1257",
		],
		ASCII,
	),
];

pub fn names() -> impl Iterator<Item = &'static str> {
	CHARSETS.iter().flat_map(|(names, _)| names.iter().copied())
}

/// How far each level is moved to the right.
#[derive(Clone, Copy)]
pub struct Indent {
	/// Columns with a line in them.
	cells: usize,
	/// Whether there is a space between the lines and the name.
	gap: bool,
}

impl Indent {
	/// `--compress`: 1 to 3, or -1 to -3 without the gap. Nothing is as 1, and
	/// other numbers are for no lines at all.
	pub fn compressed(level: i64) -> Option<Self> {
		let cells = match level.unsigned_abs() {
			0 => 3,
			level @ 1..=3 => 4 - level as usize,
			_ => return None,
		};
		Some(Self { cells, gap: level >= 0 })
	}

	pub fn width(self) -> usize {
		self.cells + usize::from(self.gap)
	}
}

/// Lines ready to print, for one level each.
pub struct Lines {
	pub down: Vec<u8>,
	pub branch: Vec<u8>,
	pub corner: Vec<u8>,
	pub blank: Vec<u8>,
	/// Beside a comment, with the space in front of it.
	pub down_to_note: Vec<u8>,
	pub blank_to_note: Vec<u8>,
	braces: [&'static str; 5],
}

impl Lines {
	/// Those of a charset; an unknown one gets ASCII.
	pub fn new(charset: &str, indent: Indent) -> Self {
		let known = CHARSETS.iter().find(|(names, _)| names.iter().any(|name| name.eq_ignore_ascii_case(charset)));
		let pieces = known.map_or(&ASCII, |(_, pieces)| pieces);
		let gap = if indent.gap { &b" "[..] } else { b"" };
		let more = indent.cells - 1;
		let space = pieces.space.repeat(more);
		// Within line drawing the spaces are part of it, if it is switched on once.
		let down = if pieces.on.is_empty() {
			[pieces.down, pieces.off, &space].concat()
		} else {
			[pieces.on, pieces.down, &space, pieces.off].concat()
		};
		let turn = |turn: &[u8]| [pieces.on, turn, &pieces.across.repeat(more), pieces.off, gap].concat();
		Self {
			branch: turn(pieces.branch),
			corner: turn(pieces.corner),
			blank: b" ".repeat(indent.width()),
			down_to_note: [&down[..], b" ", gap].concat(),
			blank_to_note: b" ".repeat(indent.width() + 1),
			down: [&down[..], gap].concat(),
			braces: pieces.braces,
		}
	}

	/// The brace in front of one of the lines of a comment.
	pub fn brace(&self, line: usize, count: usize) -> &'static str {
		let [alone, first, second, other, last] = self.braces;
		match line {
			_ if count == 1 => alone,
			0 => first,
			_ if line + 1 == count => last,
			1 => second,
			_ => other,
		}
	}
}
