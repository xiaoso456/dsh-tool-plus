//! Runs what the compiler makes. Calls do not use the stack of the thread, so
//! how deep they go is only up to `MAX_DEPTH`.

use std::{
	cmp::Ordering,
	io::{self, Write},
	rc::Rc,
};

use rand::RngExt as _;

use super::{
	arrays::{Array, MAX_INDEX},
	compiler::Dialect,
	input::Stdin,
	number::Num,
	output::Output,
	program::{Argument, Binary, Builtin, Code, Function, Local, Name, Names, Op, Place, Step},
};
use crate::host::OutputStream;

const MIN_BASE: u32 = 2;
const MAX_BASE: u32 = i32::MAX as u32;
const MAX_SCALE: u32 = i32::MAX as u32;
/// Digits go up to `Z`; POSIX has them up to `F`.
const MAX_IBASE: u32 = 36;
const MAX_STANDARD_IBASE: u32 = 16;
/// Keeps a function that never stops calling itself from taking all memory.
const MAX_DEPTH: usize = 1_000_000;

pub enum Outcome {
	Done,
	Halted,
	/// The output cannot be written.
	Broken(io::Error),
}

enum Stop {
	Error(String),
	Halted,
	Broken(io::Error),
}

impl From<io::Error> for Stop {
	fn from(error: io::Error) -> Self {
		Self::Broken(error)
	}
}

type Run<T = ()> = Result<T, Stop>;

fn fail<T>(message: impl Into<String>) -> Run<T> {
	Err(Stop::Error(message.into()))
}

/// What a local of a function hides until the function returns.
enum Hidden {
	Variable(Name, Num),
	Array(Name, Array),
}

/// Where a caller goes on, and what was so for it.
struct Frame {
	code: Rc<Code>,
	at: usize,
	function: Option<Name>,
	constant_base: Option<u32>,
	hidden: usize,
}

pub struct Machine {
	variables: Vec<Num>,
	arrays: Vec<Array>,
	functions: Vec<Option<Rc<Function>>>,
	scale: u32,
	ibase: u32,
	obase: u32,
	last: Num,
	max_ibase: u32,
	warns: bool,

	code: Rc<Code>,
	at: usize,
	/// `None` outside of functions.
	function: Option<Name>,
	/// A function reads its constants in the base there was when it was called.
	constant_base: Option<u32>,
	stack: Vec<Num>,
	frames: Vec<Frame>,
	hidden: Vec<Hidden>,

	stdin: Stdin,
	output: Output,
	errors: OutputStream,
}

impl Machine {
	pub fn new(dialect: Dialect, stdin: Stdin, output: Output, errors: OutputStream) -> Self {
		Self {
			variables: Vec::new(),
			arrays: Vec::new(),
			functions: Vec::new(),
			scale: 0,
			ibase: 10,
			obase: 10,
			last: Num::ZERO,
			max_ibase: if dialect == Dialect::Standard { MAX_STANDARD_IBASE } else { MAX_IBASE },
			warns: dialect == Dialect::Warn,
			code: Rc::default(),
			at: 0,
			function: None,
			constant_base: None,
			stack: Vec::new(),
			frames: Vec::new(),
			hidden: Vec::new(),
			stdin,
			output,
			errors,
		}
	}

	pub fn set_scale(&mut self, scale: u32) {
		self.scale = scale;
	}

	pub fn define(&mut self, function: Function, names: &Names) {
		self.make_room(names);
		let name = function.name as usize;
		self.functions[name] = Some(Rc::new(function));
	}

	pub fn is_void(&self, name: Name) -> bool {
		matches!(self.functions.get(name as usize), Some(Some(function)) if function.void)
	}

	fn make_room(&mut self, names: &Names) {
		let count = names.len();
		if self.variables.len() < count {
			self.variables.resize(count, Num::ZERO);
			self.arrays.resize_with(count, Array::default);
			self.functions.resize(count, None);
		}
	}

	pub fn flush(&mut self) -> io::Result<()> {
		self.output.flush()
	}

	/// Write to standard error, after all output so far.
	pub fn complain(&mut self, message: &str) -> io::Result<()> {
		self.output.flush()?;
		// There is nowhere to report a failure to.
		let _ = writeln!(self.errors, "{message}");
		Ok(())
	}

	pub fn run(&mut self, code: Code, names: &Names) -> Outcome {
		self.make_room(names);
		self.code = Rc::new(code);
		self.at = 0;
		while let Some(op) = self.code.ops.get(self.at).copied() {
			self.at += 1;
			let Err(stop) = self.execute(op, names) else { continue };
			let ended = match stop {
				Stop::Halted => Outcome::Halted,
				Stop::Broken(error) => Outcome::Broken(error),
				Stop::Error(message) => match self.complain(&format!("Runtime error {}: {message}", self.position(names))) {
					Ok(()) => Outcome::Done,
					Err(error) => Outcome::Broken(error),
				},
			};
			while let Some(frame) = self.frames.pop() {
				self.leave(frame);
			}
			self.stack.clear();
			return ended;
		}
		Outcome::Done
	}

	fn position(&self, names: &Names) -> String {
		let function = self.function.map_or("(main)", |name| names.get(name));
		format!("(func={function}, adr={})", self.at)
	}

	fn warn(&mut self, message: &str, names: &Names) -> Run {
		Ok(self.complain(&format!("Runtime warning {}: {message}", self.position(names)))?)
	}

	fn pop(&mut self) -> Num {
		self.stack.pop().unwrap_or(Num::ZERO)
	}

	/// Put the result of `change` in place of the value on top.
	fn change_top(&mut self, change: impl FnOnce(&Num) -> Num) {
		if let Some(top) = self.stack.last_mut() {
			*top = change(top);
		}
	}

	fn jump(&mut self, distance: i32) {
		// Counted from the jump itself, which is behind already.
		self.at = (self.at - 1).wrapping_add_signed(distance as isize);
	}

	#[inline]
	fn execute(&mut self, op: Op, names: &Names) -> Run {
		match op {
			Op::Constant(index) => self.stack.push(self.code.constants[index as usize].clone()),
			Op::Literal(index) => {
				let base = self.constant_base.unwrap_or(self.ibase);
				let value = self.code.literals[index as usize].value(base);
				self.stack.push(value);
			},
			Op::Load(Place::Variable(name)) => self.stack.push(self.variables[name as usize].clone()),
			Op::Load(place) => {
				let index = self.pop_index(place, names)?;
				self.stack.push(self.load(place, index));
			},
			Op::Peek(name) => {
				let index = self.pop();
				let at = check_index(&index, name, names)?;
				self.stack.push(index);
				self.stack.push(self.arrays[name as usize].get(at));
			},
			Op::Store(place) => {
				let value = self.pop();
				let index = self.pop_index(place, names)?;
				self.store(place, index, value.clone(), names)?;
				self.stack.push(value);
			},
			Op::Step(place, step) => self.step(place, step, names)?,
			Op::Binary(operator) => {
				let right = self.pop();
				let left = self.pop();
				let result = self.combine(operator, &left, &right, names)?;
				self.stack.push(result);
			},
			Op::Negate => {
				let value = self.pop();
				self.stack.push(value.negate());
			},
			Op::Not => self.change_top(|value| Num::from(value.is_zero())),
			Op::Truth => self.change_top(|value| Num::from(!value.is_zero())),
			Op::Builtin(builtin) => {
				let value = self.pop();
				let result = match builtin {
					Builtin::Length => Num::from(i64::from(value.length())),
					Builtin::Scale => Num::from(i64::from(value.scale())),
					Builtin::Sqrt => match value.square_root(self.scale) {
						Some(root) => root,
						None => return fail("Square root of a negative number"),
					},
				};
				self.stack.push(result);
			},
			Op::Read => self.read_number()?,
			Op::Random => self.stack.push(Num::from(i64::from(rand::rng().random_range(0..=i32::MAX)))),
			Op::Call(index) => self.call(index as usize, names)?,
			Op::Return => {
				if let Some(frame) = self.frames.pop() {
					self.leave(frame);
				}
			},
			Op::Jump(distance) => self.jump(distance),
			Op::JumpIfZero(distance) => {
				if self.pop().is_zero() {
					self.jump(distance);
				}
			},
			Op::JumpUnlessZero(distance) => {
				if !self.pop().is_zero() {
					self.jump(distance);
				}
			},
			Op::Drop => {
				self.pop();
			},
			Op::Show => {
				self.write_number()?;
				self.output.end_line()?;
			},
			Op::Write => self.write_number()?,
			Op::Text(index) => self.output.text(&self.code.texts[index as usize])?,
			Op::Limits => self.output.text(LIMITS.as_bytes())?,
			Op::Warranty => self.output.text(super::options::LICENSE.as_bytes())?,
			Op::Halt => return Err(Stop::Halted),
		}
		Ok(())
	}

	fn write_number(&mut self) -> Run {
		self.last = self.pop();
		Ok(self.output.number(&self.last.render(self.obase))?)
	}

	fn read_number(&mut self) -> Run {
		if self.stdin.may_wait() {
			self.output.flush()?;
		}
		// Input that cannot be read has no more numbers.
		let number = self.stdin.read_number().map_or(Num::ZERO, |answer| {
			let size = Num::parse(&answer.digits, self.ibase);
			if answer.negative { size.negate() } else { size }
		});
		self.stack.push(number);
		Ok(())
	}

	fn combine(&mut self, operator: Binary, left: &Num, right: &Num, names: &Names) -> Run<Num> {
		let result = match operator {
			Binary::Add => left.add(right),
			Binary::Subtract => left.subtract(right),
			Binary::Multiply => left.multiply(right, self.scale),
			Binary::Divide => return left.divide(right, self.scale).map_or_else(|| fail("Divide by zero"), Ok),
			Binary::Remainder => return left.remainder(right, self.scale).map_or_else(|| fail("Modulo by zero"), Ok),
			Binary::Raise => {
				if right.scale() > 0 {
					self.warn("non-zero scale in exponent", names)?;
				}
				let Some(exponent) = right.to_i64() else { return fail("exponent too large in raise") };
				return left.raise(exponent, self.scale).or_else(fail);
			},
			Binary::Equal => Num::from(left.compare(right) == Ordering::Equal),
			Binary::Unequal => Num::from(left.compare(right) != Ordering::Equal),
			Binary::Less => Num::from(left.compare(right) == Ordering::Less),
			Binary::LessOrEqual => Num::from(left.compare(right) != Ordering::Greater),
			Binary::Greater => Num::from(left.compare(right) == Ordering::Greater),
			Binary::GreaterOrEqual => Num::from(left.compare(right) != Ordering::Less),
		};
		Ok(result)
	}

	// Places

	/// The subscript of an element, from the stack; 0 for everything else.
	fn pop_index(&mut self, place: Place, names: &Names) -> Run<usize> {
		match place {
			Place::Element(name) => check_index(&self.pop(), name, names),
			_ => Ok(0),
		}
	}

	fn load(&self, place: Place, index: usize) -> Num {
		match place {
			Place::Variable(name) => self.variables[name as usize].clone(),
			Place::Element(name) => self.arrays[name as usize].get(index),
			Place::Scale => Num::from(i64::from(self.scale)),
			Place::Ibase => Num::from(i64::from(self.ibase)),
			Place::Obase => Num::from(i64::from(self.obase)),
			Place::Last => self.last.clone(),
			// There is none to count.
			Place::History => Num::from(-1),
		}
	}

	fn store(&mut self, place: Place, index: usize, value: Num, names: &Names) -> Run {
		match place {
			Place::Variable(name) => self.variables[name as usize] = value,
			Place::Element(name) => self.arrays[name as usize].set(index, value),
			Place::Last => self.last = value,
			Place::History => {},
			Place::Scale => {
				self.scale = if value.is_negative() {
					self.warn("negative scale, set to 0", names)?;
					0
				} else {
					self.limit(&value, "scale", 0, MAX_SCALE, names)?
				};
			},
			Place::Obase => self.obase = self.limit(&value, "obase", MIN_BASE, MAX_BASE, names)?,
			Place::Ibase => {
				self.ibase = self.limit(&value, "ibase", MIN_BASE, self.max_ibase, names)?;
				if self.warns && self.ibase > MAX_STANDARD_IBASE {
					self.warn("ibase larger than 16 is non-standard", names)?;
				}
			},
		}
		Ok(())
	}

	fn limit(&mut self, value: &Num, what: &str, least: u32, most: u32, names: &Names) -> Run<u32> {
		let given = value.to_i64().unwrap_or(if value.is_negative() { i64::MIN } else { i64::MAX });
		if given < i64::from(least) {
			self.warn(&format!("{what} too small, set to {least}"), names)?;
			return Ok(least);
		}
		if given > i64::from(most) {
			self.warn(&format!("{what} too large, set to {most}"), names)?;
			return Ok(most);
		}
		Ok(given as u32)
	}

	fn step(&mut self, place: Place, step: Step, names: &Names) -> Run {
		let index = self.pop_index(place, names)?;
		let before = self.load(place, index);
		let limits = match place {
			Place::Scale => Some(("scale", self.scale, 0, MAX_SCALE)),
			Place::Ibase => Some(("ibase", self.ibase, MIN_BASE, MAX_STANDARD_IBASE)),
			Place::Obase => Some(("obase", self.obase, MIN_BASE, MAX_BASE)),
			_ => None,
		};
		if let Some((what, value, least, most)) = limits
			&& (if step.up { value >= most } else { value <= least })
		{
			let warning = match (step.up, what) {
				(true, _) => format!("{what} too big in ++"),
				(false, "scale") => "scale can not be negative in -- ".to_owned(),
				(false, _) => format!("{what} too small in --"),
			};
			self.warn(&warning, names)?;
			self.stack.push(before);
			return Ok(());
		}
		let after = if step.up { before.add(&Num::ONE) } else { before.subtract(&Num::ONE) };
		self.stack.push(if step.after { before } else { after.clone() });
		self.store(place, index, after, names)
	}

	// Functions

	fn call(&mut self, index: usize, names: &Names) -> Run {
		let code = Rc::clone(&self.code);
		let call = &code.calls[index];
		let Some(function) = self.functions[call.function as usize].clone() else {
			return fail(format!("Function {} not defined.", names.get(call.function)));
		};
		if call.arguments.len() != function.parameters.len() {
			return fail("Parameter number mismatch");
		}
		// All are looked up before the first of them hides something.
		let mut arrays = Vec::new();
		for (parameter, argument) in function.parameters.iter().zip(&call.arguments) {
			match (*parameter, *argument) {
				(Local::Variable(_), Argument::Value) => {},
				(Local::Array(_), Argument::Array(given)) => arrays.push(self.arrays[given as usize].copy()),
				(Local::Reference(_), Argument::Array(given)) => arrays.push(self.arrays[given as usize].clone()),
				(Local::Variable(name) | Local::Array(name) | Local::Reference(name), _) => {
					return fail(format!("Parameter type mismatch parameter {}.", names.get(name)));
				},
			}
		}
		if self.frames.len() == MAX_DEPTH {
			return fail("Function calls nested too deep");
		}
		self.frames.push(Frame {
			code: std::mem::replace(&mut self.code, Rc::clone(&function.code)),
			at: std::mem::take(&mut self.at),
			function: self.function.replace(function.name),
			constant_base: self.constant_base.replace(function.constant_base.unwrap_or(self.ibase)),
			hidden: self.hidden.len(),
		});
		let first = self.stack.len() - (call.arguments.len() - arrays.len());
		let mut values = self.stack.drain(first..);
		let mut arrays = arrays.into_iter();
		let parameters = function.parameters.iter().map(|local| (local, true));
		for (local, given) in parameters.chain(function.autos.iter().map(|local| (local, false))) {
			self.hidden.push(match *local {
				Local::Variable(name) => {
					let value = if given { values.next() } else { None };
					Hidden::Variable(name, std::mem::replace(&mut self.variables[name as usize], value.unwrap_or(Num::ZERO)))
				},
				Local::Array(name) | Local::Reference(name) => {
					let array = if given { arrays.next() } else { None };
					Hidden::Array(name, std::mem::replace(&mut self.arrays[name as usize], array.unwrap_or_default()))
				},
			});
		}
		Ok(())
	}

	/// Go back to the caller; the result stays on the stack.
	fn leave(&mut self, frame: Frame) {
		for hidden in self.hidden.drain(frame.hidden..).rev() {
			match hidden {
				Hidden::Variable(name, value) => self.variables[name as usize] = value,
				Hidden::Array(name, array) => self.arrays[name as usize] = array,
			}
		}
		self.code = frame.code;
		self.at = frame.at;
		self.function = frame.function;
		self.constant_base = frame.constant_base;
	}
}

fn check_index(index: &Num, array: Name, names: &Names) -> Run<usize> {
	match index.to_i64() {
		// A fraction is cut off, unless nothing else is there.
		Some(0) if !index.is_zero() => {},
		Some(whole) if (0..=MAX_INDEX).contains(&whole) => return Ok(whole as usize),
		_ => {},
	}
	fail(format!("Array {} subscript out of bounds.", names.get(array)))
}

const LIMITS: &str = "\
BC_BASE_MAX     = 2147483647
BC_DIM_MAX      = 16777215
BC_SCALE_MAX    = 2147483647
BC_STRING_MAX   = 2147483647
MAX Exponent    = 9223372036854775807
Number of vars  = 4294967295
";
