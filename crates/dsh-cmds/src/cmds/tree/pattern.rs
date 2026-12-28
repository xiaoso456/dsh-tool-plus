//! The wildcards of `-P`, `-I` and `.info` files.
//!
//! `*` stands for anything within a name, `?` for one character, `[a-z]` and
//! `[^a-z]` for one of a set or of all others, and `**` between slashes for any
//! number of directories. `\` takes the special meaning away. A slash at the end
//! asks for a directory.

enum Token {
	Char(char),
	Any,
	Set { others: bool, ranges: Vec<(char, char)> },
	Star,
	/// `**/`: any number of directories.
	Folders,
	/// `**` at the end: all that is below.
	Below,
}

pub struct Pattern {
	tokens: Vec<Token>,
	directory: bool,
	fold: bool,
}

/// A path to compare with patterns.
pub struct Subject {
	path: Vec<char>,
	folded: Vec<char>,
	directory: bool,
}

impl Subject {
	pub fn new(path: &[u8], directory: bool) -> Self {
		let slash = |letter| if cfg!(windows) && letter == '\\' { '/' } else { letter };
		let path: Vec<char> = String::from_utf8_lossy(path).chars().map(slash).collect();
		let folded = path.iter().map(|letter| fold(*letter)).collect();
		Self { path, folded, directory }
	}
}

fn fold(letter: char) -> char {
	letter.to_lowercase().next().unwrap_or(letter)
}

impl Pattern {
	pub fn new(text: &str, ignore_case: bool) -> Self {
		let mut letters: Vec<char> = text.chars().map(|letter| if ignore_case { fold(letter) } else { letter }).collect();
		let directory = letters.len() > 1 && letters.last() == Some(&'/');
		if directory {
			letters.pop();
		}
		Self { tokens: tokens(&letters), directory, fold: ignore_case }
	}

	/// The alternatives of a pattern with `|`.
	pub fn alternatives(text: &str, ignore_case: bool) -> impl Iterator<Item = Self> {
		text.split('|').map(move |part| Self::new(part, ignore_case))
	}

	/// Whether it matches the last names of the path, as many as it has.
	pub fn matches_end(&self, subject: &Subject) -> bool {
		self.matches(subject, true)
	}

	pub fn matches_whole(&self, subject: &Subject) -> bool {
		self.matches(subject, false)
	}

	/// Goes through the path once with all places in the pattern that can have
	/// been reached, so no pattern takes long.
	fn matches(&self, subject: &Subject, from_any_name: bool) -> bool {
		if self.directory && !subject.directory {
			return false;
		}
		let path = if self.fold { &subject.folded } else { &subject.path };
		let mut reached = vec![false; self.tokens.len() + 1];
		let mut next = reached.clone();
		self.reach(&mut reached, 0);
		for (index, letter) in path.iter().enumerate() {
			if from_any_name && index > 0 && path[index - 1] == '/' {
				self.reach(&mut reached, 0);
			}
			next.fill(false);
			for (place, token) in self.tokens.iter().enumerate().filter(|(place, _)| reached[*place]) {
				match token {
					Token::Char(wanted) if wanted == letter => self.reach(&mut next, place + 1),
					Token::Any => self.reach(&mut next, place + 1),
					Token::Set { others, ranges } if *letter != '/' => {
						if ranges.iter().any(|(from, to)| (from..=to).contains(&letter)) != *others {
							self.reach(&mut next, place + 1);
						}
					},
					Token::Star if *letter != '/' => self.reach(&mut next, place),
					Token::Folders if *letter == '/' => self.reach(&mut next, place),
					Token::Folders => next[place] = true,
					Token::Below => {
						next[place] = true;
						self.reach(&mut next, place + 1);
					},
					_ => {},
				}
			}
			std::mem::swap(&mut reached, &mut next);
		}
		reached[self.tokens.len()] && !path.is_empty()
	}

	/// Mark a place, and those behind it that need no letter.
	fn reach(&self, reached: &mut [bool], place: usize) {
		reached[place] = true;
		if matches!(self.tokens.get(place), Some(Token::Star | Token::Folders)) {
			self.reach(reached, place + 1);
		}
	}
}

fn tokens(letters: &[char]) -> Vec<Token> {
	let mut tokens = Vec::with_capacity(letters.len());
	let mut at = 0;
	while at < letters.len() {
		let rest = &letters[at..];
		let new_name = at == 0 || letters[at - 1] == '/';
		let (token, length) = match rest {
			['*', '*'] if new_name => (Token::Below, 2),
			['*', '*', '/', ..] if new_name => (Token::Folders, 3),
			['*', ..] => (Token::Star, 1),
			['?', ..] => (Token::Any, 1),
			['\\', escaped, ..] => (Token::Char(*escaped), 2),
			['[', inside @ ..] => set(inside).map_or((Token::Char('['), 1), |(set, length)| (set, length + 1)),
			[letter, ..] => (Token::Char(*letter), 1),
			[] => break,
		};
		tokens.push(token);
		at += length;
	}
	tokens
}

/// A set, and its length with the closing bracket. Nothing if there is none.
fn set(letters: &[char]) -> Option<(Token, usize)> {
	let others = letters.first() == Some(&'^');
	let start = usize::from(others);
	let mut ranges = Vec::new();
	let mut at = start;
	loop {
		match &letters[at.min(letters.len())..] {
			[']', ..] if at > start => return Some((Token::Set { others, ranges }, at + 1)),
			['\\', escaped, ..] => {
				ranges.push((*escaped, *escaped));
				at += 2;
			},
			[from, '-', to, ..] if *to != ']' => {
				ranges.push((*from, *to));
				at += 3;
			},
			[letter, ..] => {
				ranges.push((*letter, *letter));
				at += 1;
			},
			[] => return None,
		}
	}
}
