//! Arrays that cost nothing to copy: a copy shares its pages with the original
//! until one of them is written to.

use std::{cell::RefCell, rc::Rc};

use super::number::Num;

pub const MAX_INDEX: i64 = 16_777_215;

const PAGE: usize = 64;

#[derive(Clone, Default)]
struct Pages(Rc<Vec<Option<Rc<[Num; PAGE]>>>>);

/// An array by reference: a clone is the same array.
#[derive(Clone, Default)]
pub struct Array(Rc<RefCell<Pages>>);

impl Array {
	/// An array of its own with the same elements.
	pub fn copy(&self) -> Self {
		Self(Rc::new(RefCell::new(self.0.borrow().clone())))
	}

	pub fn get(&self, index: usize) -> Num {
		match self.0.borrow().0.get(index / PAGE) {
			Some(Some(page)) => page[index % PAGE].clone(),
			_ => Num::ZERO,
		}
	}

	pub fn set(&self, index: usize, value: Num) {
		let mut pages = self.0.borrow_mut();
		let pages = Rc::make_mut(&mut pages.0);
		if pages.len() <= index / PAGE {
			pages.resize(index / PAGE + 1, None);
		}
		let page = pages[index / PAGE].get_or_insert_with(|| Rc::new([const { Num::ZERO }; PAGE]));
		Rc::make_mut(page)[index % PAGE] = value;
	}
}
