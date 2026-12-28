//! Turns one line of a program, or as many as a block in it takes, into
//! instructions. Precedence is that of GNU bc: from low to high `||`, `&&`,
//! `!`, comparisons, assignment, `+ -`, `* / %`, `^`, negation, `++ --`.

use std::{cell::RefCell, rc::Rc};

use super::{
	lexer::{Keyword, Lexer, Token},
	number::Num,
	program::{Argument, Binary, Builtin, Call, Code, Function, Literal, Local, Name, Names, Op, Place, Step},
};

/// What to do about constructs that POSIX does not have.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Dialect {
	#[default]
	Extended,
	Warn,
	Standard,
}

pub struct Message {
	pub line: usize,
	pub text: String,
}

pub enum Unit {
	Statements(Code),
	Definition(Function),
	/// There was an error; it has been reported.
	Nothing,
	Quit,
	End,
}

enum Fault {
	Error(String),
	Quit,
}

type Parsed<T> = Result<T, Fault>;

fn error<T>(text: impl Into<String>) -> Parsed<T> {
	Err(Fault::Error(text.into()))
}

/// Brackets, blocks and operators inside each other; keeps the stack from running out.
const MAX_NESTING: usize = 500;

const ASSIGNMENT: u8 = 5;
const NOT: u8 = 3;
const NEGATION: u8 = 9;

#[derive(Clone, Copy)]
enum Infix {
	Or,
	And,
	Plain(Binary),
}

impl Infix {
	/// The operator and how tightly it binds.
	fn find(sign: &str) -> Option<(Self, u8)> {
		let (operator, power) = match sign {
			"||" => return Some((Self::Or, 1)),
			"&&" => return Some((Self::And, 2)),
			"==" => (Binary::Equal, 4),
			"!=" => (Binary::Unequal, 4),
			"<" => (Binary::Less, 4),
			"<=" => (Binary::LessOrEqual, 4),
			">" => (Binary::Greater, 4),
			">=" => (Binary::GreaterOrEqual, 4),
			"+" => (Binary::Add, 6),
			"-" => (Binary::Subtract, 6),
			"*" => (Binary::Multiply, 7),
			"/" => (Binary::Divide, 7),
			"%" => (Binary::Remainder, 7),
			"^" => (Binary::Raise, 8),
			_ => return None,
		};
		Some((Self::Plain(operator), power))
	}

	fn is_comparison(self) -> bool {
		use Binary::*;
		matches!(self, Self::Plain(Equal | Unequal | Less | LessOrEqual | Greater | GreaterOrEqual))
	}
}

/// What the statement around an expression has to know about it.
#[derive(Clone, Copy, Default)]
struct Shape {
	void: bool,
	/// Whether there is a comparison in it.
	comparison: bool,
	assignment: bool,
	/// Whether brackets enclose all of it.
	bracketed: bool,
}

enum Operand {
	Value(Shape),
	/// `a[]`, which only a function can be given.
	Array(Name),
}

/// Jumps out of the loop at hand, to be aimed once it is complete.
#[derive(Default)]
struct Loop {
	breaks: Vec<usize>,
	continues: Vec<usize>,
}

pub struct Compiler<'a> {
	lexer: &'a mut Lexer,
	names: &'a mut Names,
	is_void: &'a dyn Fn(Name) -> bool,
	dialect: Dialect,
	next: Option<Token>,
	messages: Vec<Message>,
	failed: bool,
	code: Code,
	loops: Vec<Loop>,
	open_blocks: usize,
	/// The function being defined, and whether it is void.
	function: Option<(Name, bool)>,
	nesting: usize,
}

impl<'a> Compiler<'a> {
	pub fn new(
		lexer: &'a mut Lexer,
		names: &'a mut Names,
		is_void: &'a dyn Fn(Name) -> bool,
		dialect: Dialect,
	) -> Self {
		Self {
			lexer,
			names,
			is_void,
			dialect,
			next: None,
			messages: Vec::new(),
			failed: false,
			code: Code::default(),
			loops: Vec::new(),
			open_blocks: 0,
			function: None,
			nesting: 0,
		}
	}

	pub fn compile(mut self) -> (Unit, Vec<Message>) {
		let unit = match self.read_unit() {
			Ok(Unit::Statements(_) | Unit::Definition(_)) if self.failed => Unit::Nothing,
			Ok(unit) => unit,
			Err(Fault::Quit) => Unit::Quit,
			Err(Fault::Error(text)) => {
				self.report(self.lexer.line(), text);
				self.recover();
				Unit::Nothing
			},
		};
		(unit, self.messages)
	}

	/// Go on after the line with the error, or after the blocks that are open there.
	fn recover(&mut self) {
		let mut open = self.open_blocks;
		loop {
			match self.next.take().unwrap_or_else(|| self.lexer.next()) {
				Token::Sign("{") => open += 1,
				Token::Sign("}") => open = open.saturating_sub(1),
				Token::Newline if open == 0 => break,
				Token::End => break,
				_ => {},
			}
		}
		self.lexer.take_illegal();
	}

	fn read_unit(&mut self) -> Parsed<Unit> {
		match self.peek() {
			Token::End => return Ok(Unit::End),
			Token::Keyword(Keyword::Define) => return self.read_definition().map(Unit::Definition),
			_ => {},
		}
		loop {
			match self.peek() {
				Token::Newline | Token::End => return Ok(Unit::Statements(std::mem::take(&mut self.code))),
				Token::Sign(";") => self.skip(),
				_ => {
					self.read_statement()?;
					if !matches!(self.peek(), Token::Newline | Token::End | Token::Sign(";")) {
						return error("syntax error");
					}
				},
			}
		}
	}

	// Tokens

	fn peek(&mut self) -> &Token {
		if self.next.is_none() {
			let token = self.lexer.next();
			for (line, byte) in self.lexer.take_illegal() {
				let shown = match byte {
					0..b' ' => format!("^{}", char::from(byte + b'@')),
					_ if byte.is_ascii() && byte != 0x7f => char::from(byte).to_string(),
					_ => format!("\\{byte:03o}"),
				};
				self.report(line, format!("illegal character: {shown}"));
			}
			if token == Token::OpenComment {
				self.report(self.lexer.line(), "EOF encountered in a comment.".to_owned());
			}
			self.next = Some(token);
		}
		self.next.as_ref().unwrap_or(&Token::End)
	}

	fn skip(&mut self) {
		self.next = None;
	}

	fn take(&mut self) -> Token {
		self.peek();
		self.next.take().unwrap_or(Token::End)
	}

	fn accept(&mut self, sign: &str) -> bool {
		let found = matches!(self.peek(), Token::Sign(next) if *next == sign);
		if found {
			self.skip();
		}
		found
	}

	fn expect(&mut self, sign: &str) -> Parsed<()> {
		if self.accept(sign) { Ok(()) } else { error("syntax error") }
	}

	/// A token that cannot be here. What follows the error is counted from it.
	fn reject<T>(&mut self, token: Token) -> Parsed<T> {
		self.next = Some(token);
		error("syntax error")
	}

	fn accept_newlines(&mut self) -> bool {
		let mut found = false;
		while matches!(self.peek(), Token::Newline) {
			self.skip();
			found = true;
		}
		found
	}

	// Messages

	fn report(&mut self, line: usize, text: String) {
		self.messages.push(Message { line, text });
		self.failed = true;
	}

	/// Something POSIX does not have was used.
	fn note(&mut self, extension: &str) {
		let line = self.lexer.line();
		match self.dialect {
			Dialect::Extended => {},
			Dialect::Warn => self.messages.push(Message { line, text: format!("(Warning) {extension}") }),
			Dialect::Standard => self.report(line, format!("Error: {extension}")),
		}
	}

	// Instructions

	fn emit(&mut self, op: Op) -> usize {
		self.code.ops.push(op);
		self.code.ops.len() - 1
	}

	fn emit_constant(&mut self, value: Num) {
		self.code.constants.push(value);
		self.emit(Op::Constant(self.code.constants.len() as u32 - 1));
	}

	/// Aim the jump at `from` at the instruction `to`.
	fn aim(&mut self, from: usize, to: usize) {
		let distance = to as i32 - from as i32;
		if let Op::Jump(target) | Op::JumpIfZero(target) | Op::JumpUnlessZero(target) = &mut self.code.ops[from] {
			*target = distance;
		}
	}

	fn aim_here(&mut self, from: usize) {
		self.aim(from, self.code.ops.len());
	}

	// Statements

	fn nested<T>(&mut self, read: impl FnOnce(&mut Self) -> Parsed<T>) -> Parsed<T> {
		self.nesting += 1;
		if self.nesting > MAX_NESTING {
			return error("nesting too deep");
		}
		let result = read(self);
		self.nesting -= 1;
		result
	}

	fn read_statement(&mut self) -> Parsed<()> {
		self.nested(Self::read_statement_inner)
	}

	fn read_statement_inner(&mut self) -> Parsed<()> {
		match self.peek().clone() {
			Token::Text(text) => {
				self.skip();
				self.emit_text(text);
			},
			Token::Sign("{") => {
				self.skip();
				self.read_block()?;
			},
			Token::Keyword(keyword) => return self.read_keyword_statement(keyword),
			_ => return self.read_expression_statement(),
		}
		Ok(())
	}

	fn read_keyword_statement(&mut self, keyword: Keyword) -> Parsed<()> {
		let read = match keyword {
			Keyword::Break => Self::read_break,
			Keyword::Continue => Self::read_continue,
			Keyword::For => Self::read_for,
			Keyword::If => Self::read_if,
			Keyword::Print => Self::read_print,
			Keyword::Return => Self::read_return,
			Keyword::While => Self::read_while,
			Keyword::Quit => return Err(Fault::Quit),
			Keyword::Halt | Keyword::Limits | Keyword::Warranty => {
				self.skip();
				self.emit(match keyword {
					Keyword::Limits => Op::Limits,
					Keyword::Warranty => Op::Warranty,
					_ => Op::Halt,
				});
				return Ok(());
			},
			_ => return self.read_expression_statement(),
		};
		self.skip();
		read(self)
	}

	fn read_expression_statement(&mut self) -> Parsed<()> {
		let shape = self.read_expression(0)?;
		if shape.comparison && !shape.bracketed {
			self.note("comparison in expression");
		}
		self.emit(if shape.void || shape.assignment { Op::Drop } else { Op::Show });
		Ok(())
	}

	/// The rest of a block, after its opening bracket.
	fn read_block(&mut self) -> Parsed<()> {
		self.open_blocks += 1;
		loop {
			match self.peek() {
				Token::Newline | Token::Sign(";") => self.skip(),
				Token::Sign("}") => {
					self.skip();
					self.open_blocks -= 1;
					return Ok(());
				},
				_ => {
					self.read_statement()?;
					if !matches!(self.peek(), Token::Newline | Token::Sign(";" | "}")) {
						return error("syntax error");
					}
				},
			}
		}
	}

	/// The statement that `if`, `else`, `for` or `while` is about.
	fn read_body(&mut self) -> Parsed<()> {
		if self.accept_newlines() {
			self.note("newline not allowed");
		}
		self.read_statement()
	}

	fn read_condition(&mut self) -> Parsed<()> {
		self.expect("(")?;
		let shape = self.read_expression(0)?;
		if shape.void {
			return error("void expression");
		}
		self.expect(")")
	}

	fn read_if(&mut self) -> Parsed<()> {
		self.read_condition()?;
		let over_body = self.emit(Op::JumpIfZero(0));
		self.read_body()?;
		if !matches!(self.peek(), Token::Keyword(Keyword::Else)) {
			self.aim_here(over_body);
			return Ok(());
		}
		self.skip();
		self.note("else clause in if statement");
		let over_else = self.emit(Op::Jump(0));
		self.aim_here(over_body);
		self.read_body()?;
		self.aim_here(over_else);
		Ok(())
	}

	fn read_while(&mut self) -> Parsed<()> {
		let start = self.code.ops.len();
		self.read_condition()?;
		let condition = self.code.ops.split_off(start);
		self.read_loop(condition, Vec::new())
	}

	fn read_for(&mut self) -> Parsed<()> {
		self.expect("(")?;
		let first = self.read_for_part(";", "first")?;
		self.code.ops.extend(first);
		let condition = self.read_for_part(";", "second")?;
		let step = self.read_for_part(")", "third")?;
		// The condition stays on the stack, the others are for their effect.
		self.read_loop(condition, step)
	}

	/// One of the expressions of a `for`, up to the sign that ends it.
	fn read_for_part(&mut self, end: &str, which: &str) -> Parsed<Vec<Op>> {
		if self.accept(end) {
			self.note("Missing expression in for statement");
			return Ok(Vec::new());
		}
		let start = self.code.ops.len();
		let shape = self.read_expression(0)?;
		if shape.void {
			return error(format!("{which} expression is void"));
		}
		if which != "second" {
			if shape.comparison {
				self.note(&format!("Comparison in {which} for expression"));
			}
			self.emit(Op::Drop);
		}
		self.expect(end)?;
		Ok(self.code.ops.split_off(start))
	}

	/// A loop tests at its end, which takes one jump in each round.
	fn read_loop(&mut self, condition: Vec<Op>, step: Vec<Op>) -> Parsed<()> {
		let entry = self.emit(Op::Jump(0));
		let start = self.code.ops.len();
		self.loops.push(Loop::default());
		self.read_body()?;
		let ends = self.loops.pop().unwrap_or_default();
		for from in ends.continues {
			self.aim_here(from);
		}
		self.code.ops.extend(step);
		self.aim_here(entry);
		let again = if condition.is_empty() { Op::Jump(0) } else { Op::JumpUnlessZero(0) };
		self.code.ops.extend(condition);
		let again = self.emit(again);
		self.aim(again, start);
		for from in ends.breaks {
			self.aim_here(from);
		}
		Ok(())
	}

	fn read_break(&mut self) -> Parsed<()> {
		let jump = self.emit(Op::Jump(0));
		match self.loops.last_mut() {
			Some(innermost) => innermost.breaks.push(jump),
			None => return error("Break outside a for/while"),
		}
		Ok(())
	}

	fn read_continue(&mut self) -> Parsed<()> {
		self.note("Continue statement");
		let jump = self.emit(Op::Jump(0));
		match self.loops.last_mut() {
			Some(innermost) => innermost.continues.push(jump),
			None => return error("Continue outside a for"),
		}
		Ok(())
	}

	fn read_return(&mut self) -> Parsed<()> {
		if matches!(self.peek(), Token::Newline | Token::Sign(";" | "}") | Token::End) {
			if self.function.is_none() {
				return error("Return outside of a function.");
			}
			self.emit_constant(Num::ZERO);
			self.emit(Op::Return);
			return Ok(());
		}
		let shape = self.read_expression(0)?;
		match self.function {
			None => return error("Return outside of a function."),
			Some((_, true)) => return error("Return expression in a void function."),
			Some(_) if shape.void => return error("return requires non-void expression"),
			Some(_) => {},
		}
		if shape.comparison {
			self.note("comparison in return expression");
		}
		if !shape.bracketed {
			self.note("return expression requires parenthesis");
		}
		self.emit(Op::Return);
		Ok(())
	}

	fn read_print(&mut self) -> Parsed<()> {
		self.note("print statement");
		loop {
			if let Token::Text(text) = self.peek() {
				let text = unescape(text);
				self.skip();
				self.emit_text(text);
			} else {
				if self.read_expression(0)?.void {
					return error("void expression in print");
				}
				self.emit(Op::Write);
			}
			if !self.accept(",") {
				return Ok(());
			}
		}
	}

	fn emit_text(&mut self, text: Vec<u8>) {
		self.code.texts.push(text);
		self.emit(Op::Text(self.code.texts.len() as u32 - 1));
	}

	// Functions

	fn read_definition(&mut self) -> Parsed<Function> {
		self.skip();
		let void = matches!(self.peek(), Token::Keyword(Keyword::Void));
		if void {
			self.skip();
			self.note("void functions");
		}
		let name = self.read_name()?;
		self.function = Some((name, void));
		self.expect("(")?;
		let parameters = if self.accept(")") {
			Vec::new()
		} else {
			let parameters = self.read_locals("duplicate parameter names", true)?;
			self.expect(")")?;
			parameters
		};
		self.accept_newlines();
		self.expect("{")?;
		if !self.accept_newlines() {
			self.note("End of line required");
		}
		let mut autos = Vec::new();
		if matches!(self.peek(), Token::Keyword(Keyword::Auto)) {
			self.skip();
			autos = self.read_locals("duplicate auto variable names", false)?;
			if autos.iter().any(|auto| parameters.iter().any(|parameter| parameter.collides(*auto))) {
				return error("variable in both parameter and auto lists");
			}
			match self.take() {
				Token::Newline | Token::Sign(";") => {},
				token => return self.reject(token),
			}
		}
		self.read_block()?;
		self.emit_constant(Num::ZERO);
		self.emit(Op::Return);
		let code = Rc::new(std::mem::take(&mut self.code));
		Ok(Function { name, void, parameters, autos, constant_base: None, code })
	}

	fn read_locals(&mut self, duplicate: &str, parameters: bool) -> Parsed<Vec<Local>> {
		let mut locals: Vec<Local> = Vec::new();
		loop {
			let reference = parameters && (self.accept("*") || self.accept("&"));
			let name = self.read_name()?;
			let local = if self.accept("[") {
				self.expect("]")?;
				if reference { Local::Reference(name) } else { Local::Array(name) }
			} else if reference {
				return error("syntax error");
			} else {
				Local::Variable(name)
			};
			if reference {
				self.note("Call by variable arrays");
				self.note("Variable array parameter");
			}
			if locals.iter().any(|other| other.collides(local)) {
				return error(duplicate);
			}
			locals.push(local);
			if !self.accept(",") {
				return Ok(locals);
			}
		}
	}

	fn read_name(&mut self) -> Parsed<Name> {
		match self.take() {
			Token::Name(name) => Ok(self.find_name(&name)),
			token => self.reject(token),
		}
	}

	fn find_name(&mut self, name: &str) -> Name {
		if name.len() > 1 {
			self.note(&format!("multiple letter name - {name}"));
		}
		self.names.find(name)
	}

	// Expressions

	/// Leaves the value of an expression on the stack. Operators that bind less
	/// tightly than `floor` are left for the expression around it.
	fn read_expression(&mut self, floor: u8) -> Parsed<Shape> {
		self.nested(|this| {
			let left = this.read_operand()?;
			this.read_infixes(left, floor)
		})
	}

	fn read_infixes(&mut self, mut left: Shape, floor: u8) -> Parsed<Shape> {
		while let Token::Sign(sign) = *self.peek()
			&& let Some((infix, power)) = Infix::find(sign)
			&& power >= floor
		{
			self.skip();
			left = self.read_right(left, infix, sign, power)?;
		}
		Ok(left)
	}

	fn read_right(&mut self, left: Shape, infix: Infix, sign: &str, power: u8) -> Parsed<Shape> {
		let short = match infix {
			Infix::Or => Some((Op::JumpUnlessZero(0), Num::ONE)),
			Infix::And => Some((Op::JumpIfZero(0), Num::ZERO)),
			Infix::Plain(_) => None,
		};
		let short = short.map(|(jump, value)| {
			self.note(&format!("{sign} operator"));
			(self.emit(jump), value)
		});
		// Only powers are taken from the right.
		let floor = if sign == "^" { power } else { power + 1 };
		let right = self.read_expression(floor)?;
		if left.void || right.void {
			let with = if infix.is_comparison() { "comparison" } else { sign };
			return error(format!("void expression with {with}"));
		}
		if let Some((jump, value)) = short {
			self.emit(Op::Truth);
			let over = self.emit(Op::Jump(0));
			self.aim_here(jump);
			self.emit_constant(value);
			self.aim_here(over);
		} else if let Infix::Plain(operator) = infix {
			self.emit(Op::Binary(operator));
		}
		let comparison = infix.is_comparison() || left.comparison || right.comparison;
		Ok(Shape { comparison, ..Shape::default() })
	}

	fn read_operand(&mut self) -> Parsed<Shape> {
		match self.take() {
			Token::Number(digits) => {
				self.emit_number(digits);
				Ok(Shape::default())
			},
			Token::Name(name) => match self.read_named(&name)? {
				Operand::Value(shape) => Ok(shape),
				Operand::Array(_) => error("syntax error"),
			},
			Token::Keyword(keyword) => self.read_keyword_operand(keyword),
			Token::Sign("(") => {
				let shape = self.read_expression(0)?;
				if shape.void {
					return error("void expression in parenthesis");
				}
				self.expect(")")?;
				Ok(Shape { bracketed: true, assignment: false, ..shape })
			},
			Token::Sign("-") => {
				let shape = self.read_expression(NEGATION)?;
				if shape.void {
					return error("void expression with unary -");
				}
				self.emit(Op::Negate);
				Ok(Shape { bracketed: false, ..shape })
			},
			Token::Sign("!") => {
				self.note("! operator");
				let shape = self.read_expression(NOT)?;
				if shape.void {
					return error("void expression with !");
				}
				self.emit(Op::Not);
				Ok(Shape { bracketed: false, ..shape })
			},
			Token::Sign(sign @ ("++" | "--")) => {
				let place = self.read_place()?;
				self.emit(Op::Step(place, Step { up: sign == "++", after: false }));
				Ok(Shape::default())
			},
			token => self.reject(token),
		}
	}

	/// A single digit means the same in every base.
	fn emit_number(&mut self, digits: Vec<u8>) {
		if let [digit] = digits[..]
			&& digit != b'.'
		{
			self.emit_constant(Num::parse(&digits, 10));
			return;
		}
		self.code.literals.push(Literal { digits, known: RefCell::new(None) });
		self.emit(Op::Literal(self.code.literals.len() as u32 - 1));
	}

	/// What `++` and `--` in front can be about.
	fn read_place(&mut self) -> Parsed<Place> {
		match self.take() {
			Token::Name(name) => {
				let name = self.find_name(&name);
				if !self.accept("[") {
					return Ok(Place::Variable(name));
				}
				self.read_subscript()?;
				Ok(Place::Element(name))
			},
			Token::Keyword(keyword) if let Some(place) = self.find_special(keyword) => Ok(place),
			token => self.reject(token),
		}
	}

	fn find_special(&mut self, keyword: Keyword) -> Option<Place> {
		Some(match keyword {
			Keyword::Scale => Place::Scale,
			Keyword::Ibase => Place::Ibase,
			Keyword::Obase => Place::Obase,
			Keyword::Last => {
				self.note("Last variable");
				Place::Last
			},
			Keyword::History => {
				self.note("History variable");
				Place::History
			},
			_ => return None,
		})
	}

	/// The rest of a subscript, after the opening bracket.
	fn read_subscript(&mut self) -> Parsed<()> {
		let shape = self.read_expression(0)?;
		if shape.void {
			return error("void expression as subscript");
		}
		if shape.comparison {
			self.note("comparison in subscript");
		}
		self.expect("]")
	}

	fn read_named(&mut self, name: &str) -> Parsed<Operand> {
		let name = self.find_name(name);
		let shape = if self.accept("(") {
			self.read_call(name)
		} else if self.accept("[") {
			if self.accept("]") {
				return Ok(Operand::Array(name));
			}
			self.read_subscript()?;
			self.read_use(Place::Element(name))
		} else {
			self.read_use(Place::Variable(name))
		};
		shape.map(Operand::Value)
	}

	/// Load, assign or step something that was named, as the sign after it says.
	fn read_use(&mut self, place: Place) -> Parsed<Shape> {
		let Token::Sign(sign) = *self.peek() else {
			self.emit(Op::Load(place));
			return Ok(Shape::default());
		};
		let operator = match sign {
			"=" => None,
			"+=" => Some(Binary::Add),
			"-=" => Some(Binary::Subtract),
			"*=" => Some(Binary::Multiply),
			"/=" => Some(Binary::Divide),
			"%=" => Some(Binary::Remainder),
			"^=" => Some(Binary::Raise),
			"++" | "--" => {
				self.skip();
				self.emit(Op::Step(place, Step { up: sign == "++", after: true }));
				return Ok(Shape::default());
			},
			_ => {
				self.emit(Op::Load(place));
				return Ok(Shape::default());
			},
		};
		self.skip();
		if operator.is_some() {
			self.emit(if let Place::Element(name) = place { Op::Peek(name) } else { Op::Load(place) });
		}
		if self.read_expression(ASSIGNMENT)?.void {
			return error("Assignment of a void expression");
		}
		self.code.ops.extend(operator.map(Op::Binary));
		self.emit(Op::Store(place));
		Ok(Shape { assignment: true, ..Shape::default() })
	}

	fn read_call(&mut self, function: Name) -> Parsed<Shape> {
		let mut arguments = Vec::new();
		if !self.accept(")") {
			loop {
				arguments.push(self.read_argument()?);
				if !self.accept(",") {
					break;
				}
			}
			self.expect(")")?;
		}
		self.code.calls.push(Call { function, arguments });
		self.emit(Op::Call(self.code.calls.len() as u32 - 1));
		let void = match self.function {
			Some((name, void)) if name == function => void,
			_ => (self.is_void)(function),
		};
		Ok(Shape { void, ..Shape::default() })
	}

	fn read_argument(&mut self) -> Parsed<Argument> {
		let shape = if let Token::Name(name) = self.peek().clone() {
			self.skip();
			match self.read_named(&name)? {
				Operand::Array(name) => return Ok(Argument::Array(name)),
				Operand::Value(shape) => self.read_infixes(shape, 0)?,
			}
		} else {
			self.read_expression(0)?
		};
		if shape.void {
			return error("void argument");
		}
		if shape.comparison {
			self.note("comparison in argument");
		}
		Ok(Argument::Value)
	}

	fn read_keyword_operand(&mut self, keyword: Keyword) -> Parsed<Shape> {
		let builtin = match keyword {
			Keyword::Scale if self.accept("(") => (Builtin::Scale, "scale()"),
			Keyword::Sqrt => (Builtin::Sqrt, "sqrt()"),
			Keyword::Length => (Builtin::Length, "length()"),
			Keyword::Read | Keyword::Random => {
				self.expect("(")?;
				self.expect(")")?;
				let (op, note) = if keyword == Keyword::Read { (Op::Read, "read function") } else { (Op::Random, "random function") };
				self.note(note);
				self.emit(op);
				return Ok(Shape::default());
			},
			_ => {
				let Some(place) = self.find_special(keyword) else { return error("syntax error") };
				return self.read_use(place);
			},
		};
		let (builtin, shown) = builtin;
		if keyword != Keyword::Scale {
			self.expect("(")?;
		}
		if self.read_expression(0)?.void {
			return error(format!("void expression in {shown}"));
		}
		self.expect(")")?;
		self.emit(Op::Builtin(builtin));
		Ok(Shape::default())
	}
}

/// The escapes of `print`; a backslash before anything else drops both.
fn unescape(text: &[u8]) -> Vec<u8> {
	let mut result = Vec::with_capacity(text.len());
	let mut bytes = text.iter().copied();
	while let Some(byte) = bytes.next() {
		if byte != b'\\' {
			result.push(byte);
			continue;
		}
		result.extend(match bytes.next() {
			Some(b'a') => Some(0x07),
			Some(b'b') => Some(0x08),
			Some(b'f') => Some(0x0c),
			Some(b'n') => Some(b'\n'),
			Some(b'q') => Some(b'"'),
			Some(b'r') => Some(b'\r'),
			Some(b't') => Some(b'\t'),
			Some(b'\\') => Some(b'\\'),
			_ => None,
		});
	}
	result
}
