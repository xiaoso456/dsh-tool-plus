//! What zip tells about itself.

pub const USAGE: &str = "\
Usage: zip [options] [-b path] [-t mmddyyyy] [-n suffixes] [archive list] [-xi list]
  Adds or replaces entries of the archive from the list, which can include the
  special name - to pack standard input. If archive and list are left out, zip
  packs standard input to standard output.
  -f   freshen: only changed files      -u   update: only changed or new files
  -d   delete entries in archive        -m   move into archive (delete files)
  -r   recurse into directories         -j   junk (don't record) directory names
  -0   store only                       -l   convert LF to CR LF (-ll CR LF to LF)
  -1   compress faster                  -9   compress better
  -q   quiet operation                  -v   verbose operation/print version info
  -c   add one-line comments            -z   add archive comment
  -@   read names from stdin            -o   make archive as old as latest entry
  -x   exclude the following names      -i   include only the following names
  -D   do not add directory entries     -T   test archive integrity
  -X   exclude extra file attributes    -y   store symbolic links as such
  -e   encrypt                          -n   don't compress these suffixes
  -A   adjust self-extracting archive   -J   junk archive prefix (unzipsfx)
  -h2  show more help
";

const MORE: &str = "\
Options and names may be mixed. Short options can be joined (-rq9), a value may
follow its option directly, after = or as the next argument, and long names may
be cut short. -- ends the options. ZIPOPT or ZIP in the environment gives more.

What to do with an existing archive:
  (default)   add new files, replace entries of the same name
  -u          add new files, replace entries older than the file
  -f          replace entries older than the file, add nothing
  -d          delete entries that match the patterns
  -U          copy entries that match the patterns, to --out
  -FS         make the archive match the files, deleting other entries
  -DF         write only changed and new files, to --out
  -O path     (--out) leave the archive alone and write the result there

Which files:
  -r          names are taken with all that is below them
  -R          everything below the current directory that matches the patterns
  -x -i list  leave out, or keep only, what matches; ends at -option, @, or the
              end of the line; @file reads patterns from a file
  -t -tt date from this date on, before this date (mmddyyyy or yyyy-mm-dd)
  -MM         a name that is not found is an error
  In patterns, * and ? also match /, and [a-z] one of these characters. With -ws
  they stop at /, which ** still matches. -nw turns all of it off.

How to store:
  -0 to -9    speed against size; -Z store, deflate or bzip2
  -n .a:.b    store files with these suffixes, -n : compresses them all
  -P secret   encrypt with this password, -e asks for it. This is the old zip
              encryption, which every unzip can open and which is not secure.
  -k          names as on DOS, -UN=escape names in ASCII
  -fz         always with Zip64, -fz- never

Output:
  -b dir      write the temporary archive there
  -T          test before the archive is replaced, -TT cmd with this command
  -sf         only show the names, -sc the command line, -so all options
  -db -dc -du show bytes to go, entries to go, and sizes
  -lf file    write a log; -la appends to it, -li also lists the entries

Not supported: split archives (-s) and repairing (-F, -FF).
";

pub const LICENSE: &str = "\
zip of dsh-cmds, MIT License.
It contains zlib, Copyright (C) 1995-2026 Jean-loup Gailly and Mark Adler.
The software is provided \"as is\", without warranty of any kind.
";

pub fn more() -> String {
	format!("{USAGE}\n{MORE}")
}

pub fn version() -> String {
	format!(
		"zip (dsh-cmds) {}\nCommand line of Zip 3.0. Compression methods: store, deflate, bzip2.\nZip64 and the old zip encryption are supported.\n",
		env!("CARGO_PKG_VERSION")
	)
}
