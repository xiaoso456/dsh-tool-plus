//! Which names the options let into an archive.

use crate::pattern::{Pattern, Style};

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
