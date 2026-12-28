//! The wildcards of zip, matched against whole names in an archive.

/// What the options say about all patterns.
#[derive(Clone, Copy, Default)]
pub struct Style {
	pub ignore_case: bool,
	/// `*` and `?` stop at `/`, and `**` does not.
	pub stop_at_slash: bool,
	/// Every character stands for itself.
	pub literal: bool,
}

enum Token {
	Is(char),
	One,
	Many,
	/// Like `Many`, and over `/` whatever the style is.
	Any,
	Set { except: bool, ranges: Vec<(char, char)> },
	/// Stands in for bad syntax, which matches nothing.
	Never,
}

pub struct Pattern {
	tokens: Vec<Token>,
	style: Style,
	text: String,
}

fn fold(c: char, style: Style) -> char {
	if style.ignore_case { c.to_lowercase().next().unwrap_or(c) } else { c }
}

/// The inside of brackets, and what follows them; `None` if they are not closed.
fn read_set(text: &str) -> Option<(Token, &str)> {
	let (except, mut rest) = match text.strip_prefix(['!', '^']) {
		Some(rest) => (true, rest),
		None => (false, text),
	};
	let mut ranges: Vec<(char, char)> = Vec::new();
	let mut open_range = false;
	loop {
		let mut chars = rest.chars();
		let mut c = chars.next()?;
		let escaped = c == '\\';
		if escaped {
			c = chars.next()?;
		}
		rest = chars.as_str();
		match (c, escaped) {
			(']', false) => {
				if open_range {
					ranges.push(('-', '-'));
				}
				return Some((Token::Set { except, ranges }, rest));
			},
			('-', false) if !open_range && !ranges.is_empty() => open_range = true,
			_ if std::mem::take(&mut open_range) => {
				if let Some(last) = ranges.last_mut() {
					last.1 = c;
				}
			},
			_ => ranges.push((c, c)),
		}
	}
}

impl Pattern {
	pub fn new(text: &str, style: Style) -> Self {
		let mut tokens = Vec::new();
		let mut rest = text;
		while let Some(c) = rest.chars().next() {
			rest = &rest[c.len_utf8()..];
			tokens.push(match c {
				_ if style.literal => Token::Is(fold(c, style)),
				'?' => Token::One,
				'*' if !style.stop_at_slash => Token::Any,
				'*' => match rest.strip_prefix('*') {
					Some(after) => {
						rest = after;
						Token::Any
					},
					None => Token::Many,
				},
				'[' => match read_set(rest) {
					Some((set, after)) => {
						rest = after;
						set
					},
					None => Token::Never,
				},
				'\\' => match rest.chars().next() {
					Some(next) => {
						rest = &rest[next.len_utf8()..];
						Token::Is(fold(next, style))
					},
					None => Token::Never,
				},
				_ => Token::Is(fold(c, style)),
			});
		}
		Self { tokens, style, text: text.to_owned() }
	}

	pub fn components(&self) -> usize {
		self.text.matches('/').count() + 1
	}

	pub fn matches(&self, name: &str) -> bool {
		// Every place in the pattern that the name so far may have led to.
		let mut places = vec![false; self.tokens.len() + 1];
		places[0] = true;
		self.pass_empty(&mut places);
		for c in name.chars() {
			let mut next = vec![false; places.len()];
			for (at, token) in self.tokens.iter().enumerate().filter(|(at, _)| places[*at]) {
				let inside = !self.style.stop_at_slash || c != '/';
				match token {
					Token::Is(wanted) => next[at + 1] |= fold(c, self.style) == *wanted,
					Token::One => next[at + 1] |= inside,
					Token::Many => next[at] |= inside,
					Token::Any => next[at] = true,
					Token::Set { except, ranges } => next[at + 1] |= self.in_ranges(c, ranges) != *except,
					Token::Never => {},
				}
			}
			self.pass_empty(&mut next);
			places = next;
		}
		places[self.tokens.len()]
	}

	/// `*` may also stand for nothing.
	fn pass_empty(&self, places: &mut [bool]) {
		for (at, token) in self.tokens.iter().enumerate() {
			if places[at] && matches!(token, Token::Many | Token::Any) {
				places[at + 1] = true;
			}
		}
	}

	fn in_ranges(&self, c: char, ranges: &[(char, char)]) -> bool {
		let within = |c: char| ranges.iter().any(|(first, last)| (*first..=*last).contains(&c));
		within(c) || (self.style.ignore_case && (c.to_lowercase().any(within) || c.to_uppercase().any(within)))
	}
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
	Include,
	Exclude,
	/// Of `-R`: it is held against the last components of a name.
	Select,
}

/// What `-i`, `-x` and `-R` let through.
#[derive(Default)]
pub struct Filter(Vec<(Role, Pattern)>);

impl Filter {
	pub fn new(patterns: Vec<(Role, String)>, style: Style) -> Self {
		let patterns = patterns.into_iter().filter(|(_, text)| !text.is_empty());
		Self(patterns.map(|(role, text)| (role, Pattern::new(&text, style))).collect())
	}

	pub fn is_empty(&self) -> bool {
		self.0.is_empty()
	}

	pub fn keeps(&self, name: &str) -> bool {
		let one_of = |wanted: Role| {
			let mut patterns = self.0.iter().filter(|(role, _)| *role == wanted).map(|(_, pattern)| pattern).peekable();
			patterns.peek().is_none()
				|| patterns.any(|pattern| pattern.matches(if wanted == Role::Select { last_components(name, pattern.components()) } else { name }))
		};
		let excluded = self.0.iter().any(|(role, pattern)| *role == Role::Exclude && pattern.matches(name));
		!excluded && one_of(Role::Include) && one_of(Role::Select)
	}
}

fn last_components(name: &str, count: usize) -> &str {
	name.rmatch_indices('/').nth(count - 1).map_or(name, |(at, _)| &name[at + 1..])
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn matches_as_zip_does() {
		let plain = Style::default();
		let stop = Style { stop_at_slash: true, ..plain };
		let fold = Style { ignore_case: true, ..plain };
		let literal = Style { literal: true, ..plain };
		let cases = [
			("*.txt", "dir/a.txt", plain, true),
			("*.txt", "dir/a.txt", stop, false),
			("dir/*", "dir/sub/x", stop, false),
			("dir/**", "dir/sub/x", stop, true),
			("dir/*", "dir/", stop, true),
			("dir?x", "dir/x", plain, true),
			("dir?x", "dir/x", stop, false),
			("a*b*c", "a--b--b--c", plain, true),
			("a*b*c", "a--b--b--", plain, false),
			("[a-c]x", "bx", plain, true),
			("[!a-c]x", "bx", plain, false),
			("[^a-c]x", "dx", plain, true),
			("[a-]x", "-x", plain, true),
			("[-a]x", "-x", plain, true),
			("[A-C]x", "bx", fold, true),
			("[ab", "[ab", plain, false),
			("[ab", "[ab", literal, true),
			("\\*", "*", plain, true),
			("\\*", "x", plain, false),
			("a\\", "a\\", plain, false),
			("A.TXT", "a.txt", plain, false),
			("A.TXT", "a.txt", fold, true),
			("?", "中", plain, true),
			("", "", plain, true),
		];
		for (pattern, name, style, expected) in cases {
			assert_eq!(Pattern::new(pattern, style).matches(name), expected, "{pattern} against {name}");
		}
	}

	#[test]
	fn many_stars_do_not_take_forever() {
		assert!(!Pattern::new(&"*a".repeat(200), Style::default()).matches(&format!("{}b", "a".repeat(2000))));
	}

	#[test]
	fn filters_combine() {
		let filter = |patterns: &[(Role, &str)]| {
			Filter::new(patterns.iter().map(|(role, text)| (*role, (*text).to_owned())).collect(), Style::default())
		};
		let cases = [
			(filter(&[]), "a.txt", true),
			(filter(&[(Role::Include, "*.txt"), (Role::Exclude, "dir/*")]), "a.txt", true),
			(filter(&[(Role::Include, "*.txt"), (Role::Exclude, "dir/*")]), "dir/a.txt", false),
			(filter(&[(Role::Include, "*.txt"), (Role::Include, "*.c")]), "x.c", true),
			(filter(&[(Role::Select, "c.txt")]), "deep/down/c.txt", true),
			(filter(&[(Role::Select, "down/*.txt")]), "deep/down/c.txt", true),
			(filter(&[(Role::Select, "deep/*.txt")]), "deep/down/c.txt", false),
			(filter(&[(Role::Select, "*.txt"), (Role::Include, "a*")]), "b.txt", false),
		];
		for (at, (filter, name, expected)) in cases.iter().enumerate() {
			assert_eq!(filter.keeps(name), *expected, "case {at}: {name}");
		}
	}
}
