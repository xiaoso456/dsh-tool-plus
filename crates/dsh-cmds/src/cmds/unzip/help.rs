//! What unzip and zipinfo tell about themselves.

pub const UNZIP: &str = "\
Usage: unzip [-Z] [options] file[.zip] [list] [-x xlist] [-d exdir]
  Extracts the files in list, or all but those in xlist, to the directory exdir.
  file and the lists may have wildcards. -Z works as zipinfo (\"unzip -Z\" for usage).
  -p   extract to standard output       -l   list files (short format)
  -f   freshen existing files only      -t   test the archive
  -u   update files, create new ones    -z   show the archive comment only
  -v   list verbosely/show version      -T   set time of archive to that of latest
  -c   as -p, with the names            -x   leave out the files that follow
  -d   extract into this directory      -hh  show more help
  -n   never overwrite existing files   -q   quiet (-qq even quieter)
  -o   overwrite without asking         -a   convert text files (-aa all files)
  -j   junk (don't make) directories    -B   keep existing files as name~
  -C   ignore case in patterns          -L   lowercase names of old systems (-LL all)
  -P   password for encrypted files     -W   * and ? stop at /, ** does not
  -U   names in ASCII, as #U00e4        -UU  ignore the fields for Unicode names
  -O, -I charset   encoding of names that are not in UTF-8, such as gbk
  -X   restore owner and group          -K   keep setuid, setgid and sticky bits
  -D   don't restore directory times    -DD  don't restore any times
";

const MORE: &str = "\
Options can be joined (-qo) and come before the archive. -- in front of a letter
turns an option off again. -x and -d may also follow the names. UNZIP or UNZIPOPT
in the environment gives more options, ZIPINFO or ZIPINFOOPT for zipinfo.

Archives:
  file        .zip or .ZIP is added if there is no such file
  '*.zip'     several archives, one after the other; quote it for the shell

Which files:
  *           any characters, also /, unless -W is given
  ?           one character
  [a-z] [!a]  one of these characters, and one that is none of these
  \\           takes the next character as it is

Files that exist already:
  (default)   asks: [y]es, [n]o, [A]ll, [N]one, [r]ename
  -o          overwrites them
  -n          leaves them alone
  -u          overwrites older ones, still asking without -o
  -f          the same, and creates no files

Names:
  ../ and leading / are left out, -: keeps ../ in
  Control characters are left out, -^ keeps them
  ;1 at the end, a version of VMS, is left out, -V keeps it

Encrypted files:
  -P secret   takes this password for all files; without it, unzip asks. Other
              users may see a password on the command line.
  Both the old zip encryption and AES can be read.

Not supported: split archives, and the methods reduce, LZMA, PPMd and WavPack.
-F and -M are accepted and do nothing.
";

pub const ZIPINFO: &str = "\
Usage: zipinfo [options] file[.zip] [list] [-x xlist]
   or: unzip -Z [options] file[.zip] [list] [-x xlist]
  Lists the files in list, or all but those in xlist. file and the lists may have
  wildcards.
  -1   names only, one per line         -2   as -1, but -h, -t and -z work
  -s   short format, as ls -l (default) -m   medium format, with compression
  -l   long format, with packed size    -v   verbose, all there is to know
  -h   header line                      -t   totals line
  -z   archive comment                  -T   times as 20240102.030405
  -C   ignore case in patterns          -x   leave out the files that follow
  -W   * and ? stop at /, ** does not   -U   names in ASCII (-UU no Unicode fields)
  -O, -I charset   encoding of names that are not in UTF-8, such as gbk
";

pub fn more() -> String {
	format!("{UNZIP}\n{MORE}")
}

/// `environment` is what the variables for options have in them.
pub fn version(environment: &[(&str, Option<String>)]) -> String {
	let mut text = format!(
		"unzip (dsh-cmds) {}\nCommand line of UnZip 6.00 as in Ubuntu. Compression methods: store, shrink,\n\
		implode, deflate, deflate64, bzip2. Zip64, the old zip encryption and AES are\nsupported.\n\n\
		UnZip and ZipInfo environment options:\n",
		env!("CARGO_PKG_VERSION")
	);
	for (name, value) in environment {
		text += &format!("{name:>16}:  {}\n", value.as_deref().unwrap_or("[none]"));
	}
	text
}
