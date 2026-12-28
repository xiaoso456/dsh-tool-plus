//! Format strings: `16/1 "%02x " "\n"` is two units, which are read here and
//! taken apart into the pieces that `display` shows one after another.

use super::{
	color::{self, Rule, Wrong},
	printf::Layout,
};

/// How the bytes of a piece are shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Conversion {
	/// `%c`
	Character,
	/// `%_c`: a character, its escape or its octal number.
	Escaped,
	/// `%_p`: a character or a dot.
	Printable,
	/// `%_u`: a character or its name.
	Named,
	/// `%s`
	Text,
	/// `%d` and `%i`
	Signed,
	/// One of `ouxX`
	Unsigned(u8),
	/// One of `efgEG`
	Float(u8),
	/// `%_a` and `%_A` in the notation `d`, `o` or `x`
	Address(u8),
}

#[derive(Debug)]
pub struct Field {
	pub conversion: Conversion,
	pub layout: Layout,
	/// How many bytes of the input it shows.
	pub bytes: usize,
	pub colors: Vec<Rule>,
}

/// Some text and the conversion after it.
#[derive(Debug)]
pub struct Piece {
	pub text: Vec<u8>,
	pub field: Option<Field>,
}

#[derive(Debug)]
pub struct Unit {
	pub times: usize,
	pub pieces: Vec<Piece>,
	/// The last time, the space at the end is left out.
	pub trims: bool,
}

pub struct Program {
	/// The units of each format.
	pub formats: Vec<Vec<Unit>>,
	/// What is shown once, after everything: the last unit with `%_A`.
	pub end: Vec<Piece>,
	/// How many bytes are shown at a time.
	pub block: usize,
}

/// A unit as it was written.
struct Source {
	times: usize,
	/// Whether the times were given, and are not to be changed.
	counted: bool,
	/// Bytes for each time, or 0.
	bytes: usize,
	text: Vec<u8>,
}

impl Program {
	pub fn compile(formats: &[Vec<u8>], colors: bool) -> Result<Self, String> {
		let sources: Vec<_> = formats.iter().map(|format| read(format)).collect::<Result<_, _>>()?;
		let mut compiled = Vec::new();
		for units in &sources {
			let units: Vec<_> = units.iter().map(|unit| Compiled::new(unit, colors)).collect::<Result<_, _>>()?;
			let bytes = units.iter().try_fold(0_usize, |sum, unit| sum.checked_add(unit.bytes.checked_mul(unit.times)?));
			compiled.push((bytes.ok_or("Numerical result out of range")?, units));
		}
		let block = compiled.iter().map(|(bytes, _)| *bytes).max().unwrap_or(0);
		let mut program = Self { formats: Vec::new(), end: Vec::new(), block };
		for (bytes, mut units) in compiled {
			if let Some(last) = units.last_mut()
				&& !last.counted
				&& last.bytes > 0
			{
				last.times += (block - bytes) / last.bytes;
			}
			let mut shown = Vec::new();
			let mut ended = false;
			for unit in units {
				if unit.at_end {
					program.end = unit.pieces;
					ended = true;
				} else if !ended {
					shown.push(unit.finish());
				}
			}
			program.formats.push(shown);
		}
		Ok(program)
	}
}

struct Compiled {
	times: usize,
	counted: bool,
	bytes: usize,
	pieces: Vec<Piece>,
	at_end: bool,
}

impl Compiled {
	fn new(source: &Source, colors: bool) -> Result<Self, String> {
		let mut reader = Reader { source, rest: &source.text, colors, at_end: false };
		let mut pieces = Vec::new();
		let mut converts = false;
		while let Some(piece) = reader.piece()? {
			let more = piece.field.as_ref().is_some_and(|field| !matches!(field.conversion, Conversion::Address(_)));
			if more && converts && source.bytes > 0 {
				return Err("byte count with multiple conversion characters".into());
			}
			converts |= more;
			pieces.push(piece);
		}
		let taken = pieces.iter().filter_map(|piece| piece.field.as_ref()).map(|field| field.bytes).sum();
		let bytes = if source.bytes > 0 { source.bytes } else { taken };
		Ok(Self { times: source.times, counted: source.counted, bytes, pieces, at_end: reader.at_end })
	}

	fn finish(self) -> Unit {
		let ends_in_space = self
			.pieces
			.last()
			.is_some_and(|piece| piece.field.is_none() && piece.text.last().is_some_and(|&byte| is_space(byte)));
		Unit { times: self.times, trims: self.times > 1 && ends_in_space, pieces: self.pieces }
	}
}

fn is_space(byte: u8) -> bool {
	matches!(byte, b' ' | b'\t'..=b'\r')
}

fn skip_space(text: &[u8]) -> &[u8] {
	&text[text.iter().position(|&byte| !is_space(byte)).unwrap_or(text.len())..]
}

/// A number at the beginning, and what follows it.
fn number(text: &[u8]) -> Option<(usize, &[u8])> {
	let (digits, rest) = text.split_at(text.iter().position(|byte| !byte.is_ascii_digit()).unwrap_or(text.len()));
	let number = std::str::from_utf8(digits).ok()?.parse::<i32>().ok()?;
	Some((usize::try_from(number).ok()?, rest))
}

fn bad(text: &[u8]) -> String {
	format!("bad format {{{}}}", String::from_utf8_lossy(text))
}

/// Splits a format into its units.
fn read(format: &[u8]) -> Result<Vec<Source>, String> {
	let mut units = Vec::new();
	let mut rest = skip_space(format);
	while !rest.is_empty() {
		units.push(read_unit(&mut rest).ok_or_else(|| bad(format))?);
		rest = skip_space(rest);
	}
	Ok(units)
}

fn read_unit(rest: &mut &[u8]) -> Option<Source> {
	let digit = |rest: &[u8]| rest.first().is_some_and(u8::is_ascii_digit);
	let mut unit = Source { times: 1, counted: false, bytes: 0, text: Vec::new() };
	if digit(rest) {
		(unit.times, *rest) = number(rest)?;
		unit.counted = true;
		rest.first().filter(|&&byte| is_space(byte) || byte == b'/')?;
		*rest = skip_space(&rest[1..]);
	}
	if let Some(after) = rest.strip_prefix(b"/") {
		*rest = skip_space(after);
	}
	if digit(rest) {
		(unit.bytes, *rest) = number(rest)?;
		rest.first().filter(|&&byte| is_space(byte))?;
		*rest = skip_space(rest);
	}
	let text = rest.strip_prefix(b"\"")?;
	let end = text.iter().position(|&byte| byte == b'"')?;
	unit.text = unescape(&text[..end]);
	*rest = &text[end + 1..];
	Some(unit)
}

fn unescape(text: &[u8]) -> Vec<u8> {
	let mut plain = Vec::with_capacity(text.len());
	let mut bytes = text.iter().copied();
	while let Some(byte) = bytes.next() {
		plain.extend(if byte == b'\\' {
			bytes.next().map(|escaped| match escaped {
				b'a' => 0x07,
				b'b' => 0x08,
				b'f' => 0x0c,
				b'n' => b'\n',
				b'r' => b'\r',
				b't' => b'\t',
				b'v' => 0x0b,
				other => other,
			})
		} else {
			Some(byte)
		});
	}
	plain
}

/// Takes the text of a unit apart.
struct Reader<'a> {
	source: &'a Source,
	rest: &'a [u8],
	colors: bool,
	at_end: bool,
}

impl Reader<'_> {
	fn piece(&mut self) -> Result<Option<Piece>, String> {
		let all = self.rest;
		if all.is_empty() {
			return Ok(None);
		}
		let Some(at) = all.iter().position(|&byte| byte == b'%') else {
			return Ok(Some(Piece { text: std::mem::take(&mut self.rest).to_vec(), field: None }));
		};
		let text = all[..at].to_vec();
		let rest = &all[at + 1..];
		let end = rest.iter().position(|byte| !b".#-+ 0123456789".contains(byte)).ok_or_else(|| self.bad())?;
		let layout = Layout::parse(&rest[..end]).ok_or_else(|| self.bad())?;
		self.rest = &rest[end..];
		let (conversion, bytes) = self.conversion(&rest[..end])?;
		let colors = self.color_rules(bytes)?;
		Ok(Some(Piece { text, field: Some(Field { conversion, layout, bytes, colors }) }))
	}

	fn bad(&self) -> String {
		bad(&self.source.text)
	}

	/// Reads the letters of the conversion after `layout`.
	fn conversion(&mut self, layout: &[u8]) -> Result<(Conversion, usize), String> {
		let own = self.rest.first() == Some(&b'_');
		let length = match self.rest {
			[b'_', b'a' | b'A', ..] => 3,
			_ if own => 2,
			_ => 1,
		};
		let (letters, rest) = self.rest.split_at(length.min(self.rest.len()));
		let name = String::from_utf8_lossy(letters);
		let (conversion, default, others): (_, _, &[usize]) = match letters {
			b"c" => (Conversion::Character, 1, &[]),
			b"_c" => (Conversion::Escaped, 1, &[]),
			b"_p" => (Conversion::Printable, 1, &[]),
			b"_u" => (Conversion::Named, 1, &[]),
			b"d" | b"i" => (Conversion::Signed, 4, &[1, 2, 8]),
			[letter @ (b'o' | b'u' | b'x' | b'X')] => (Conversion::Unsigned(*letter), 4, &[1, 2, 8]),
			[letter @ (b'e' | b'f' | b'g' | b'E' | b'G')] => (Conversion::Float(*letter), 8, &[4]),
			b"s" => {
				let digits = layout.iter().position(|&byte| byte == b'.').map(|at| &layout[at + 1..]);
				let bytes = match (self.source.bytes, digits.and_then(number)) {
					(0, Some((precision, _))) => precision,
					(0, None) => return Err("%s requires a precision or a byte count".into()),
					(bytes, _) => bytes,
				};
				self.rest = rest;
				return Ok((Conversion::Text, bytes));
			},
			[b'_', which @ (b'a' | b'A'), notation @ (b'd' | b'o' | b'x')] => {
				self.at_end |= *which == b'A';
				self.rest = rest;
				return Ok((Conversion::Address(*notation), 0));
			},
			_ => return Err(format!("bad conversion character %{name}")),
		};
		let bytes = if self.source.bytes == 0 { default } else { self.source.bytes };
		if bytes != default && !others.contains(&bytes) {
			return Err(format!("bad byte count for conversion character {name}"));
		}
		self.rest = rest;
		Ok((conversion, bytes))
	}

	/// Reads `_L[...]`, if it is there. It ends at the last bracket of the unit.
	fn color_rules(&mut self, bytes: usize) -> Result<Vec<Rule>, String> {
		let Some(rest) = self.rest.strip_prefix(b"_L") else { return Ok(Vec::new()) };
		let bad_rules = || "bad conversion character %_L";
		let end = rest.iter().rposition(|&byte| byte == b']').ok_or_else(bad_rules)?;
		self.rest = &rest[end + 1..];
		if !self.colors {
			return Ok(Vec::new());
		}
		let start = rest[..end].iter().position(|&byte| byte == b'[').ok_or_else(bad_rules)?;
		let rules = &rest[start + 1..end];
		color::parse(rules, bytes).map_err(|wrong| match wrong {
			Wrong::Format => bad(rules),
			Wrong::Length => "bad byte count for conversion character _L".into(),
		})
	}
}
