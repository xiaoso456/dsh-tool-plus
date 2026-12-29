//! Command lines read the way GNU programs read them: options and names in any
//! order, `-dk`, `-Ssuffix`, `--suffix=x`, `--` before names, and long names cut
//! short. The messages are those of the C library on Linux.

pub struct Spec {
	/// The letters, as for `getopt()`: followed by `:` when it takes a value, and by
	/// `::` when it may have one, which then has to be attached.
	pub short: &'static str,
	/// Long names with the letter they stand for.
	pub long: &'static [(&'static str, char)],
}

#[derive(Debug, PartialEq, Eq)]
pub enum Item {
	Option(char, Option<String>),
	Operand(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Value {
	Never,
	Attached,
	Always,
}

/// A decimal number the way C programs read one: blanks and a sign may come first.
/// Too large ones count as the largest.
pub fn whole_number(text: &str) -> Option<i64> {
	let text = text.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '\x0b');
	let (sign, digits) = text.strip_prefix('-').map_or((1, text.strip_prefix('+').unwrap_or(text)), |digits| (-1, digits));
	let all = !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
	all.then(|| sign * digits.parse().unwrap_or(i64::MAX))
}

impl Spec {
	/// Whether the letter takes a value, or `None` if it is unknown.
	fn value(&self, letter: char) -> Option<Value> {
		let at = self.short.find(letter).filter(|_| letter != ':')?;
		let after = &self.short[at + letter.len_utf8()..];
		Some(match (after.starts_with("::"), after.starts_with(':')) {
			(true, _) => Value::Attached,
			(_, true) => Value::Always,
			_ => Value::Never,
		})
	}

	fn find_long(&self, given: &str) -> Result<(&'static str, char), String> {
		if let Some(exact) = self.long.iter().find(|(name, _)| *name == given) {
			return Ok(*exact);
		}
		let candidates: Vec<_> = self.long.iter().filter(|(name, _)| name.starts_with(given)).collect();
		match candidates.as_slice() {
			[] => Err(format!("unrecognized option '--{given}'")),
			[first, others @ ..] if others.iter().all(|other| other.1 == first.1) => Ok(**first),
			_ => {
				let names: Vec<_> = candidates.iter().map(|(name, _)| format!("'--{name}'")).collect();
				Err(format!("option '--{given}' is ambiguous; possibilities: {}", names.join(" ")))
			},
		}
	}

	pub fn parse(&self, args: &[String]) -> Result<Vec<Item>, String> {
		self.each(args).collect()
	}

	/// For a command that acts on the options one by one: what comes before a mistake
	/// counts, as in `--help --mistake`.
	pub fn each(&self, args: &[String]) -> impl Iterator<Item = Result<Item, String>> {
		let mut items = Vec::new();
		let mistake = self.read(args, &mut items).err();
		items.into_iter().map(Ok).chain(mistake.map(Err))
	}

	fn read(&self, args: &[String], items: &mut Vec<Item>) -> Result<(), String> {
		let mut args = args.iter();
		while let Some(arg) = args.next() {
			if arg == "--" {
				items.extend(args.by_ref().cloned().map(Item::Operand));
			} else if let Some(long) = arg.strip_prefix("--") {
				items.push(self.read_long(long, &mut args)?);
			} else if let Some(letters) = arg.strip_prefix('-').filter(|letters| !letters.is_empty()) {
				self.read_short(letters, &mut args, items)?;
			} else {
				items.push(Item::Operand(arg.clone()));
			}
		}
		Ok(())
	}

	fn read_long<'a>(&self, given: &str, rest: &mut impl Iterator<Item = &'a String>) -> Result<Item, String> {
		let (given, attached) = given.split_once('=').map_or((given, None), |(name, value)| (name, Some(value.to_owned())));
		let (name, letter) = self.find_long(given)?;
		match (self.value(letter), &attached) {
			(Some(Value::Always), _) => {},
			(Some(Value::Attached), _) | (_, None) => return Ok(Item::Option(letter, attached)),
			(_, Some(_)) => return Err(format!("option '--{name}' doesn't allow an argument")),
		}
		let value = attached.or_else(|| rest.next().cloned()).ok_or_else(|| format!("option '--{name}' requires an argument"))?;
		Ok(Item::Option(letter, Some(value)))
	}

	fn read_short<'a>(
		&self,
		letters: &str,
		rest: &mut impl Iterator<Item = &'a String>,
		items: &mut Vec<Item>,
	) -> Result<(), String> {
		for (at, letter) in letters.char_indices() {
			let attached = &letters[at + letter.len_utf8()..];
			match self.value(letter) {
				None => return Err(format!("invalid option -- '{letter}'")),
				Some(Value::Never) => items.push(Item::Option(letter, None)),
				Some(Value::Attached) => {
					items.push(Item::Option(letter, (!attached.is_empty()).then(|| attached.to_owned())));
					break;
				},
				Some(Value::Always) => {
					let value = if attached.is_empty() { rest.next().cloned() } else { Some(attached.to_owned()) };
					let value = value.ok_or_else(|| format!("option requires an argument -- '{letter}'"))?;
					items.push(Item::Option(letter, Some(value)));
					break;
				},
			}
		}
		Ok(())
	}
}
