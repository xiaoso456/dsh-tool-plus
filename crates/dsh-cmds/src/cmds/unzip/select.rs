//! Which entries the command line is about.

use super::console::Console;
use crate::pattern::{Pattern, Style};

struct Wish {
	pattern: Pattern,
	text: String,
	matched: bool,
}

pub struct Selection {
	wanted: Vec<Wish>,
	unwanted: Vec<Wish>,
}

impl Selection {
	pub fn new(wanted: &[String], unwanted: &[String], style: Style) -> Self {
		let read = |texts: &[String]| {
			let wish = |text: &String| Wish { pattern: Pattern::new(text, style), text: text.clone(), matched: false };
			texts.iter().map(wish).collect()
		};
		Self { wanted: read(wanted), unwanted: read(unwanted) }
	}

	/// Only the first pattern that matches gets the credit.
	pub fn takes(&mut self, name: &str) -> bool {
		let first = |wishes: &mut Vec<Wish>| {
			let found = wishes.iter_mut().find(|wish| wish.pattern.matches(name));
			found.map(|wish| wish.matched = true).is_some()
		};
		(self.wanted.is_empty() || first(&mut self.wanted)) && !first(&mut self.unwanted)
	}

	/// Tells which patterns matched nothing, and whether there are wanted ones among them.
	pub fn complain(&self, console: &mut Console) -> bool {
		let idle = |wishes: &[Wish]| wishes.iter().filter(|wish| !wish.matched).map(|wish| wish.text.clone()).collect::<Vec<_>>();
		let wanted = idle(&self.wanted);
		for text in &wanted {
			console.tell(format!("caution: filename not matched:  {text}\n"));
		}
		for text in idle(&self.unwanted) {
			console.tell(format!("caution: excluded filename not matched:  {text}\n"));
		}
		!wanted.is_empty()
	}
}
