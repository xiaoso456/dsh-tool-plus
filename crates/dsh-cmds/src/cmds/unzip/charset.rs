//! The encodings that names had before archives could say that they are UTF-8.
//!
//! The system converts them. What it uses for lack of anything better is chosen by the
//! language, as in the unzip of Ubuntu.

use super::archive::Host;

/// An encoding as the system knows it.
#[cfg(unix)]
#[derive(Clone, Debug, PartialEq)]
struct Page(std::ffi::CString);

#[cfg(windows)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Page(u32);

/// Which encoding to take for which archive.
#[derive(Default)]
pub struct Charsets {
	/// The one the user wants for all.
	forced: Option<Page>,
	/// Of DOS, and of the names in most archives made on Windows.
	oem: Option<Page>,
	ansi: Option<Page>,
}

/// Where a text comes from.
#[derive(Clone, Copy)]
pub struct Origin {
	pub host: Host,
	pub version: u8,
	/// From the header in front of a member, not from the directory.
	pub local: bool,
}

impl Charsets {
	pub fn of_system() -> Self {
		let (oem, ansi) = Page::defaults();
		Self { forced: None, oem, ansi }
	}

	/// Takes the encoding for everything that does not say what it is. `false` if the
	/// system does not know it.
	pub fn force(&mut self, name: &str) -> bool {
		self.forced = Page::named(name);
		self.forced.is_some()
	}

	/// Decodes a text that belongs to no entry.
	pub fn decode_plain(&self, bytes: &[u8]) -> String {
		self.decode(bytes, Origin { host: Host::FAT, version: 0, local: false })
	}

	pub fn decode(&self, bytes: &[u8], origin: Origin) -> String {
		if let Some(text) = self.forced.as_ref().and_then(|page| page.decode(bytes)) {
			return text;
		}
		if let Ok(text) = str::from_utf8(bytes) {
			return text.to_owned();
		}
		let ansi = match origin.host {
			Host::NTFS => origin.version >= 20,
			Host::FAT => origin.local && matches!(origin.version, 25 | 26 | 40),
			Host::HPFS => false,
			_ => true,
		};
		let page = if ansi { &self.ansi } else { &self.oem };
		page.as_ref().and_then(|page| page.decode(bytes)).unwrap_or_else(|| decode_first_pc(bytes))
	}
}

/// Code page 437, which has a character for every byte.
fn decode_first_pc(bytes: &[u8]) -> String {
	const HIGH: &str = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐\
		└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u{a0}";
	let high: Vec<char> = HIGH.chars().collect();
	bytes.iter().map(|byte| byte.checked_sub(128).map_or(char::from(*byte), |at| high[usize::from(at)])).collect()
}

#[cfg(windows)]
impl Page {
	fn defaults() -> (Option<Self>, Option<Self>) {
		use windows_sys::Win32::Globalization::{GetACP, GetOEMCP};
		// SAFETY: they take nothing and only return a number.
		unsafe { (Some(Self(GetOEMCP())), Some(Self(GetACP()))) }
	}

	fn named(name: &str) -> Option<Self> {
		use windows_sys::Win32::Globalization::IsValidCodePage;
		let name = name.to_ascii_lowercase().replace('_', "-");
		let digits = name.trim_start_matches(|c: char| !c.is_ascii_digit());
		let number = match name.as_str() {
			"gbk" | "gb2312" | "euc-cn" => 936,
			"gb18030" => 54936,
			"big5" => 950,
			"shift-jis" | "sjis" => 932,
			"euc-jp" => 20932,
			"euc-kr" | "uhc" => 949,
			"latin1" => 28591,
			"koi8-r" => 20866,
			"koi8-u" => 21866,
			"utf-8" | "utf8" => 65001,
			"ascii" | "us-ascii" => 20127,
			name if name.starts_with("iso-8859-") => 28590 + digits.parse::<u32>().ok()?.min(100),
			name if ["", "cp", "ibm", "windows-", "ms"].contains(&name.trim_end_matches(digits)) => digits.parse().ok()?,
			_ => return None,
		};
		// SAFETY: it only looks at the number.
		(unsafe { IsValidCodePage(number) } != 0).then_some(Self(number))
	}

	fn decode(&self, bytes: &[u8]) -> Option<String> {
		use windows_sys::Win32::Globalization::{MB_ERR_INVALID_CHARS, MultiByteToWideChar};
		if bytes.is_empty() {
			return Some(String::new());
		}
		let length = i32::try_from(bytes.len()).ok()?;
		// No code page makes more units than there are bytes.
		let mut wide = vec![0u16; bytes.len()];
		// SAFETY: the lengths are those of the buffers.
		let count = unsafe { MultiByteToWideChar(self.0, MB_ERR_INVALID_CHARS, bytes.as_ptr(), length, wide.as_mut_ptr(), length) };
		wide.truncate(usize::try_from(count).ok().filter(|count| *count > 0)?);
		String::from_utf16(&wide).ok()
	}
}

#[cfg(unix)]
impl Page {
	fn defaults() -> (Option<Self>, Option<Self>) {
		let set = |name: &&str| std::env::var(name).ok().filter(|value| !value.is_empty());
		let locale = ["LC_ALL", "LC_CTYPE", "LANG"].iter().find_map(set).unwrap_or_default();
		let (oem, ansi) = pages_of(&locale).unzip();
		let named = |number: u16| Self::named(&format!("CP{number}"));
		(oem.and_then(named), ansi.and_then(named))
	}

	fn named(name: &str) -> Option<Self> {
		let page = Self(std::ffi::CString::new(name).ok()?);
		page.decode(b"").map(|_| page)
	}

	fn decode(&self, bytes: &[u8]) -> Option<String> {
		// SAFETY: both names end with zero.
		let converter = unsafe { libc::iconv_open(c"UTF-8".as_ptr(), self.0.as_ptr()) };
		if converter.addr() == usize::MAX {
			return None;
		}
		let mut from = bytes.as_ptr().cast_mut().cast::<libc::c_char>();
		let mut left = bytes.len();
		// A character takes at most four bytes, and at least one byte makes one.
		let mut text = vec![0u8; bytes.len() * 4 + 4];
		let mut to = text.as_mut_ptr().cast::<libc::c_char>();
		let mut room = text.len();
		// SAFETY: the pointers and lengths are those of the two buffers, and iconv does
		// not change the bytes it reads.
		let result = unsafe {
			let result = libc::iconv(converter, &mut from, &mut left, &mut to, &mut room);
			libc::iconv_close(converter);
			result
		};
		text.truncate(text.len() - room);
		(result != usize::MAX && left == 0).then_some(())?;
		String::from_utf8(text).ok()
	}
}

/// The code pages that Windows has in a language: that of DOS and that of Windows.
#[cfg(unix)]
fn pages_of(locale: &str) -> Option<(u16, u16)> {
	let (name, script) = locale.split_once('@').unwrap_or((locale, ""));
	let name = name.split(['.', ':']).next()?;
	let (language, country) = name.split_once('_').unwrap_or((name, ""));
	Some(match (language, country) {
		("zh", "CN" | "SG") => (936, 936),
		("zh", "TW" | "HK") => (950, 950),
		("ja", _) => (932, 932),
		("ko", _) => (949, 949),
		("th", _) => (874, 874),
		("vi", _) => (1258, 1258),
		("az" | "uz", _) if script == "cyrillic" => (866, 1251),
		("az" | "uz" | "tr", _) => (857, 1254),
		("sr", _) if script == "latin" => (852, 1250),
		("sr", _) => (855, 1251),
		("be" | "bg" | "kk" | "ky" | "mk" | "mn" | "ru" | "tt" | "uk", _) => (866, 1251),
		("cs" | "hr" | "hu" | "pl" | "ro" | "sk" | "sl" | "sq", _) => (852, 1250),
		("et" | "lt" | "lv", _) => (775, 1257),
		("ar" | "fa" | "ur", _) => (720, 1256),
		("el", _) => (737, 1253),
		("he", _) => (862, 1255),
		("en", "PH" | "ZA" | "US" | "ZW") | ("ga" | "iv" | "sw", _) => (437, 1252),
		(
			"af" | "ast" | "br" | "ca" | "kw" | "cy" | "da" | "de" | "en" | "es" | "eu" | "fi" | "fo" | "fr" | "gd" | "gv"
			| "gl" | "id" | "is" | "it" | "ms" | "nl" | "nn" | "nb" | "pt" | "rm" | "sv" | "wa",
			_,
		) => (850, 1252),
		_ => return None,
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	const GBK: &[u8] = b"\xd6\xd0\xce\xc4";

	fn origin(host: Host) -> Origin {
		Origin { host, version: 20, local: false }
	}

	#[test]
	fn every_byte_has_a_character() {
		let all: Vec<u8> = (0..=255).collect();
		assert_eq!(decode_first_pc(&all).chars().count(), 256);
		assert_eq!(decode_first_pc(b"a\x80\xff"), "aÇ\u{a0}");
	}

	#[test]
	fn the_chosen_encoding_comes_first() {
		let mut charsets = Charsets::default();
		assert_eq!(charsets.decode("中文".as_bytes(), origin(Host::FAT)), "中文");
		assert_eq!(charsets.decode(GBK, origin(Host::UNIX)), "╓╨╬─");
		for name in ["gbk", "CP936", "GB18030"] {
			assert!(charsets.force(name), "{name}");
			assert_eq!(charsets.decode(GBK, origin(Host::UNIX)), "中文", "{name}");
		}
		// This is no text in the chosen encoding.
		assert_eq!(charsets.decode(b"\xff", origin(Host::FAT)), "\u{a0}");
		assert!(!charsets.force("nothing-like-this"));
	}

	#[cfg(unix)]
	#[test]
	fn the_language_decides_otherwise() {
		assert_eq!(pages_of("zh_CN.UTF-8"), Some((936, 936)));
		assert_eq!(pages_of("en_US.UTF-8"), Some((437, 1252)));
		assert_eq!(pages_of("de_DE@euro"), Some((850, 1252)));
		assert_eq!(pages_of("C.UTF-8"), None);
	}
}
