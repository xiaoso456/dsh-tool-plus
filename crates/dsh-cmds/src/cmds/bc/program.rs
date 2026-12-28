//! What the compiler makes and the machine runs.

use std::{cell::RefCell, collections::HashMap, rc::Rc};

use super::number::Num;

/// The place of a name in the tables of the machine. A variable, an array and
/// a function of the same name share it.
pub type Name = u32;

#[derive(Default)]
pub struct Names {
	places: HashMap<Rc<str>, Name>,
	list: Vec<Rc<str>>,
}

impl Names {
	pub fn find(&mut self, name: &str) -> Name {
		if let Some(place) = self.places.get(name) {
			return *place;
		}
		let place = self.list.len() as Name;
		let name: Rc<str> = name.into();
		self.list.push(Rc::clone(&name));
		self.places.insert(name, place);
		place
	}

	pub fn get(&self, name: Name) -> &str {
		&self.list[name as usize]
	}

	pub fn len(&self) -> usize {
		self.list.len()
	}
}

/// Something that can be assigned to.
#[derive(Clone, Copy, Debug)]
pub enum Place {
	Variable(Name),
	/// Its subscript is on the stack.
	Element(Name),
	Scale,
	Ibase,
	Obase,
	Last,
	History,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Binary {
	Add,
	Subtract,
	Multiply,
	Divide,
	Remainder,
	Raise,
	Equal,
	Unequal,
	Less,
	LessOrEqual,
	Greater,
	GreaterOrEqual,
}

#[derive(Clone, Copy, Debug)]
pub enum Builtin {
	Sqrt,
	Length,
	Scale,
}

#[derive(Clone, Copy, Debug)]
pub struct Step {
	pub up: bool,
	/// Whether the value is the one from before.
	pub after: bool,
}

/// Instructions take their operands from the stack and leave the result there.
/// Jumps are relative, so a finished piece of code can be moved.
#[derive(Clone, Copy, Debug)]
pub enum Op {
	Constant(u32),
	/// A constant whose value depends on `ibase`.
	Literal(u32),
	Load(Place),
	/// Like `Load` for an element, but keeps the subscript for the `Store`.
	Peek(Name),
	Store(Place),
	Step(Place, Step),
	Binary(Binary),
	Negate,
	Not,
	/// Make it 0 or 1.
	Truth,
	Builtin(Builtin),
	Read,
	Random,
	Call(u32),
	Return,
	Jump(i32),
	JumpIfZero(i32),
	JumpUnlessZero(i32),
	Drop,
	/// Write a number and end the line.
	Show,
	/// Write a number.
	Write,
	Text(u32),
	Limits,
	Warranty,
	Halt,
}

pub struct Literal {
	pub digits: Vec<u8>,
	/// The value in the base it was last needed in.
	pub known: RefCell<Option<(u32, Num)>>,
}

#[derive(Clone, Copy, Debug)]
pub enum Argument {
	/// On the stack.
	Value,
	Array(Name),
}

pub struct Call {
	pub function: Name,
	pub arguments: Vec<Argument>,
}

#[derive(Default)]
pub struct Code {
	pub ops: Vec<Op>,
	pub constants: Vec<Num>,
	pub literals: Vec<Literal>,
	pub texts: Vec<Vec<u8>>,
	pub calls: Vec<Call>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Local {
	Variable(Name),
	Array(Name),
	/// An array parameter that stands for the caller's array.
	Reference(Name),
}

impl Local {
	/// Whether both take the same place.
	pub fn collides(self, other: Self) -> bool {
		match (self, other) {
			(Self::Variable(one), Self::Variable(two)) => one == two,
			(Self::Variable(_), _) | (_, Self::Variable(_)) => false,
			(Self::Array(one) | Self::Reference(one), Self::Array(two) | Self::Reference(two)) => one == two,
		}
	}
}

pub struct Function {
	pub name: Name,
	pub void: bool,
	pub parameters: Vec<Local>,
	pub autos: Vec<Local>,
	/// The base its constants are in, if not the one there is at the call.
	pub constant_base: Option<u32>,
	pub code: Rc<Code>,
}

impl Literal {
	pub fn value(&self, base: u32) -> Num {
		let mut known = self.known.borrow_mut();
		match &*known {
			Some((known_base, value)) if *known_base == base => value.clone(),
			_ => {
				let value = Num::parse(&self.digits, base);
				*known = Some((base, value.clone()));
				value
			},
		}
	}
}
