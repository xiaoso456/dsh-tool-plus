//! Builds the official command lines of zstd, xz and xxd out of `vendor/`, the first
//! two against the libraries that the crates `zstd-sys` and `liblzma-sys` build.

use std::{
	env, fs,
	path::{Path, PathBuf},
};

/// The directory a library crate names for its headers.
fn headers_of(library: &str) -> PathBuf {
	let variable = format!("DEP_{library}_INCLUDE");
	PathBuf::from(env::var(&variable).unwrap_or_else(|_| panic!("{variable} is not set")))
}

fn sources_in(directory: &str) -> Vec<PathBuf> {
	println!("cargo:rerun-if-changed={directory}");
	let mut sources: Vec<PathBuf> = fs::read_dir(directory)
		.unwrap_or_else(|error| panic!("{directory}: {error}"))
		.map(|entry| entry.unwrap().path())
		.filter(|path| path.extension().is_some_and(|extension| extension == "c"))
		.collect();
	sources.sort();
	sources
}

/// The number behind `#define <name>` in a header.
fn number_in(header: &Path, name: &str) -> u32 {
	let text = fs::read_to_string(header).unwrap_or_else(|error| panic!("{}: {error}", header.display()));
	text.lines()
		.filter_map(|line| line.trim_start_matches('#').trim().strip_prefix("define ")?.trim().strip_prefix(name))
		.find_map(|rest| rest.split_whitespace().next()?.parse().ok())
		.unwrap_or_else(|| panic!("{name} is not in {}", header.display()))
}

/// A command line only fits the library it was released with.
fn assert_version(vendored: &str, header: &Path, prefix: &str, last: &str) {
	let library = ["MAJOR", "MINOR", last].map(|part| number_in(header, &format!("{prefix}_{part} ")).to_string()).join(".");
	let expected = fs::read_to_string(format!("{vendored}/VERSION")).expect("the VERSION file of a vendored source");
	assert_eq!(expected.trim(), library, "update {vendored} to the version of the library, see vendor/README.md");
}

fn c_build() -> cc::Build {
	let mut build = cc::Build::new();
	build.warnings(false).define("NDEBUG", None).define("LZMA_API_STATIC", None);
	build
}

fn build_zstd(windows: bool) {
	let library = headers_of("ZSTD");
	assert_version("vendor/zstd", &library.join("zstd.h"), "ZSTD_VERSION", "RELEASE");
	let mut build = c_build();
	build
		.files(sources_in("vendor/zstd/programs"))
		// They include "../lib/zstd.h": from this directory that is the library's own.
		.include(&library)
		.include(headers_of("Z"))
		.include(headers_of("LZMA"))
		.define("main", "dsh_zstd_main")
		.define("ZSTD_MULTITHREAD", None)
		.define("ZSTD_LEGACY_SUPPORT", "1")
		.define("XXH_NAMESPACE", "ZSTD_")
		.define("ZSTD_GZCOMPRESS", None)
		.define("ZSTD_GZDECOMPRESS", None)
		.define("ZSTD_LZMACOMPRESS", None)
		.define("ZSTD_LZMADECOMPRESS", None);
	if windows {
		build.define("_CRT_SECURE_NO_WARNINGS", None).define("_CRT_NONSTDC_NO_WARNINGS", None).include("native").flag("/FIclosed_pipe.h");
	}
	build.compile("dsh_zstd_cli");
}

/// What the C library of Windows does differently from others.
fn build_windows_streams() {
	c_build().file("native/closed_pipe.c").file("native/line_ends.c").compile("dsh_windows_streams");
}

fn build_xz(windows: bool) {
	let library = headers_of("LZMA");
	assert_version("vendor/xz", &library.join("lzma/version.h"), "LZMA_VERSION", "PATCH");
	let mut build = c_build();
	build
		.files(sources_in("vendor/xz/src/xz"))
		.files(sources_in("vendor/xz/src/common"))
		.include("native/xz")
		.include("vendor/xz/src/common")
		.include(&library)
		.define("HAVE_CONFIG_H", None)
		.define("main", "dsh_xz_main");
	if windows {
		build.file("native/getopt.c").include("native");
	}
	build.compile("dsh_xz_cli");
}

fn build_xxd(windows: bool) {
	let mut build = c_build();
	build.file("vendor/xxd/xxd.c").define("main", "dsh_xxd_main").define("UNIX", None);
	if windows {
		// The part for Windows writes "\r\n", the one for Cygwin what Linux does.
		build.define("CYGWIN", None).include("native/xxd").file("native/xxd/windows.c");
	}
	build.compile("dsh_xxd_cli");
}

/// Cargo reads `.cargo/config.toml` of the directory it starts in, not of the crate.
fn assert_runtime_included() {
	let msvc = env::var("CARGO_CFG_TARGET_ENV").is_ok_and(|environment| environment == "msvc");
	let included = env::var("CARGO_CFG_TARGET_FEATURE").is_ok_and(|features| features.split(',').any(|feature| feature == "crt-static"));
	assert!(!msvc || included, "the program would need vcruntime140.dll: run cargo in crates/dsh-cmds, without RUSTFLAGS");
}

fn main() {
	println!("cargo:rerun-if-changed=build.rs");
	println!("cargo:rerun-if-changed=native");
	println!("cargo:rerun-if-changed=vendor");
	let windows = env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows";
	build_zstd(windows);
	build_xz(windows);
	build_xxd(windows);
	if windows {
		assert_runtime_included();
		build_windows_streams();
		// UTF-8 for the C code, or names outside the system's code page cannot be opened.
		let manifest = env::current_dir().unwrap().join("vendor/xz/src/common/w32_application.manifest");
		println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
		println!("cargo:rustc-link-arg-bins=/MANIFESTINPUT:{}", manifest.display());
	}
}
