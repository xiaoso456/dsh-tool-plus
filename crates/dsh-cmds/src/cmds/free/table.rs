//! How the numbers are shown.

use std::fmt::Write;

use super::{
	memory::{Memory, Part},
	options::{Options, Scale},
};

pub fn render(memory: &Memory, options: &Options) -> String {
	let scale = options.scale;
	let cache = memory.buffers + memory.cached;
	let mut out = String::new();
	if options.line {
		let numbers = [("SwapUse", memory.swap.used), ("CachUse", cache), (" MemUse", memory.used()), ("MemFree", memory.free)];
		for (name, bytes) in numbers {
			let _ = write!(out, "{name} {:>11} ", scale.show(bytes));
		}
		out.push('\n');
		return out;
	}
	let names: &[&str] = if options.wide { &["buffers", "cache"] } else { &["buff/cache"] };
	let _ = write!(out, "{:9}{:>11} {:>11} {:>11} {:>11}", "", "total", "used", "free", "shared");
	for name in names {
		let _ = write!(out, " {name:>11}");
	}
	let _ = writeln!(out, " {:>11}", "available");

	let mut row = |name: &str, numbers: &[i64]| {
		let numbers: Vec<_> = numbers.iter().map(|&bytes| format!("{:>11}", scale.show_signed(bytes))).collect();
		let _ = writeln!(out, "{name:9}{}", numbers.join(" "));
	};
	let caches: &[u64] = if options.wide { &[memory.buffers, memory.cached] } else { &[cache] };
	let first = [memory.total, memory.used(), memory.free, memory.shared];
	row("Mem:", &[&first, caches, &[memory.available]].concat().into_iter().map(signed).collect::<Vec<_>>());
	let mut part = |name: &str, part: &Part| row(name, &[signed(part.total), signed(part.used), signed(part.free)]);
	if options.lohi {
		part("Low:", &memory.low);
		part("High:", &memory.high);
	}
	part("Swap:", &memory.swap);
	if options.total {
		let swap = &memory.swap;
		part("Total:", &Part { total: memory.total + swap.total, used: memory.used() + swap.used, free: memory.free + swap.free });
	}
	if options.committed {
		// More can be promised than the limit. The original then shows a huge number.
		let (limit, promised) = (signed(memory.commit_limit), signed(memory.committed));
		row("Comm:", &[limit, promised, limit - promised]);
	}
	out
}

fn signed(bytes: u64) -> i64 {
	i64::try_from(bytes).unwrap_or(i64::MAX)
}

impl Scale {
	fn show_signed(self, bytes: i64) -> String {
		let text = self.show(bytes.unsigned_abs());
		if bytes < 0 { format!("-{text}") } else { text }
	}

	fn show(self, bytes: u64) -> String {
		let step: u64 = if self.si { 1000 } else { 1024 };
		match self.steps {
			Some(steps) => (bytes / step.pow(steps)).to_string(),
			None => human(bytes, step),
		}
	}
}

/// The largest unit that leaves at most three digits, or two of which one is a fraction.
fn human(bytes: u64, step: u64) -> String {
	if bytes < 1000 {
		return format!("{bytes}B");
	}
	let mut unit = step;
	for name in ["K", "M", "G", "T", "P", "E"] {
		let suffix = if step == 1024 { "i" } else { "" };
		let number = bytes as f64 / unit as f64;
		let short = format!("{number:.1}");
		if short.len() <= 3 {
			return format!("{short}{name}{suffix}");
		}
		if number < 1000.0 {
			return format!("{}{name}{suffix}", number.trunc());
		}
		unit = unit.saturating_mul(step);
	}
	format!("{bytes}B")
}
