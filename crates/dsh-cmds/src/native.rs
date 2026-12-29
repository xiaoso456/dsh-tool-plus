//! The command lines of zstd, xz and xxd as their projects publish them, built from
//! `vendor/`. They read the arguments, the standard streams and their
//! environment variables themselves.

use std::{
	ffi::{CString, c_char, c_int},
	iter, ptr,
};

// They bring the libraries the C code is linked with.
use liblzma_sys as _;
use libz_sys as _;
use zstd_sys as _;

#[cfg(windows)]
unsafe extern "C" {
	/// Ends lines the way Linux does, for `awk` and `grep` behind a pipe.
	fn dsh_keep_line_ends();
	/// The same for files that are opened without saying what they are.
	fn dsh_keep_line_ends_in_files();
}

type Main = unsafe extern "C" fn(c_int, *mut *mut c_char) -> c_int;

unsafe extern "C" {
	fn dsh_zstd_main(argc: c_int, argv: *mut *mut c_char) -> c_int;
	fn dsh_xz_main(argc: c_int, argv: *mut *mut c_char) -> c_int;
	fn dsh_xxd_main(argc: c_int, argv: *mut *mut c_char) -> c_int;
	/// Unlike `std::process::exit`, which on Windows drops what C still holds to be written.
	fn exit(code: c_int) -> !;
}

/// `name` decides what it does without options: `zstdcat` is not `zstd`.
fn run(main: Main, name: &str, args: &[String]) -> i32 {
	let Ok(owned) = iter::once(name).chain(args.iter().map(String::as_str)).map(CString::new).collect::<Result<Vec<_>, _>>() else {
		eprintln!("{name}: an argument contains a NUL character");
		return 1;
	};
	let mut argv: Vec<*mut c_char> = owned.into_iter().map(CString::into_raw).chain(iter::once(ptr::null_mut())).collect();
	// SAFETY: it only sets the mode of the standard streams, which nothing uses yet.
	#[cfg(windows)]
	unsafe {
		dsh_keep_line_ends();
	}
	// SAFETY: argv holds `argc` writable strings and the null after them. They are
	// never freed, because threads of the C code may still look at them at exit.
	// A C program ends with `exit` as well, and nothing of Rust is waiting here.
	unsafe { exit(main((argv.len() - 1) as c_int, argv.as_mut_ptr())) }
}

pub fn zstd(name: &str, args: &[String]) -> i32 {
	run(dsh_zstd_main, name, args)
}

pub fn xz(name: &str, args: &[String]) -> i32 {
	run(dsh_xz_main, name, args)
}

pub fn xxd(name: &str, args: &[String]) -> i32 {
	// SAFETY: it only sets a default for files that are opened later.
	#[cfg(windows)]
	unsafe {
		dsh_keep_line_ends_in_files();
	}
	run(dsh_xxd_main, name, args)
}
