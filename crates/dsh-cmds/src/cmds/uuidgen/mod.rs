//! `uuidgen`, with the options, messages and output of the one on Linux (util-linux
//! 2.42.4, compared by its behavior).

mod options;
mod uuid;

use self::{
	options::{Kind, Request},
	uuid::Uuid,
};
use crate::host::{Host, Refusal};

/// How much is collected before it is written.
const CHUNK: usize = 1 << 16;

pub fn run(name: &str, args: &[String]) -> i32 {
	let mut host = Host::for_process(name);
	let result = work(&mut host, args);
	host.conclude(result)
}

fn work(host: &mut Host, args: &[String]) -> Result<i32, Refusal> {
	match options::parse(args)? {
		Request::Generate { kind, count } => generate(host, &kind, count)?,
		Request::Help => host.stdout.print(options::HELP)?,
		Request::Version => host.stdout.print(options::VERSION)?,
	}
	Ok(0)
}

fn generate(host: &mut Host, kind: &Kind, count: u32) -> Result<(), Refusal> {
	let clock = uuid::Clock::start();
	let mut lines = Vec::new();
	for index in 0..count {
		let uuid = match kind {
			Kind::Random => Uuid::random(),
			Kind::Time => clock.v1(index),
			Kind::TimeV6 => clock.v6(index),
			Kind::TimeV7 => Uuid::v7(),
			Kind::Md5 { namespace, name } => Uuid::md5(namespace, name),
			Kind::Sha1 { namespace, name } => Uuid::sha1(namespace, name),
		};
		uuid.write(&mut lines);
		lines.push(b'\n');
		if lines.len() >= CHUNK {
			host.stdout.print(&lines)?;
			lines.clear();
		}
	}
	host.stdout.print(lines)
}
