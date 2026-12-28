//! What tree tells about itself.

pub const USAGE: &str = "\
usage: tree [-acdfghilnpqrstuvxACDFJNQRSUX] [-L level] [-P pattern] [-I pattern]
	[-H baseHREF] [-T title] [-o file] [--long-options] [--] [directory ...]
	(tree --help lists all options)";

const OPTIONS: &str = "
A value of a long option follows as the next argument or after =.

Which files:
  -a              also those whose names start with a dot
  -d              directories only
  -l              enter links to directories
  -x              stay on one file system
  -L level        not more than so many levels
  -P pattern      only files that match; * ? [a-z] [^a-z] **, | between patterns,
                  / at the end for directories
  -I pattern      not what matches
  --ignore-case   patterns take capitals and small letters as the same
  --matchdirs     -P is for directories too, and takes all that is in them
  --prune         leave out empty directories
  --filelimit n   do not list directories with more than n entries
  --gitignore     leave out what git ignores
  --gitfile file  and what the patterns in this file ignore
  --fromfile      the operands are files with a path on each line (. for stdin)
  --fromtabfile   the operands are files indented by tabs (. for stdin)
  --fflinks       with --fromfile: name -> target is a link

What about them:
  -f              the path from the operand on
  -F              / * = | after directories, programs, sockets and pipes
  -p              permissions
  -u, -g          owner and group (not on Windows)
  -s              size in bytes
  -h, --si        size with a unit, in steps of 1024 or 1000
  --du            directories have the size of all that is listed in them
  -D              time of the last change (with -c, of the status)
  --timefmt fmt   the time in this format
  --inodes        number of the file on its device
  --device        number of the device
  --info          comments from .info files
  --infofile file and from this file
  -q, -N, -Q      unprintable characters as ?, as they are; names in quotes
  --noreport      no count at the end

Order:
  -v              by name, with numbers by their value
  -t, -c          by the time of the last change of contents or status
  -U              as they come from the system
  -r              the other way round
  --sort order    name, version, size, mtime, ctime or none
  --dirsfirst     directories before files
  --filesfirst    files before directories

How it looks:
  -i              without lines
  -A, -S          lines of ANSI terminals or code page 437
  --charset name  lines in this encoding
  --compress n    narrower lines, 1 to 3, or -1 to -3 without a space
  --condense      directories with nothing but a directory share its line
  --metafirst     what is told about files comes before the lines
  -C, -n          with or without colours
  --hyperlink     names are links in terminals that know them; --scheme and
                  --authority change the start of the address

Other formats:
  -J, -X          JSON or XML
  -H baseHREF     a page with links that start with baseHREF; with - before it
                  baseHREF is the operand itself
  -T title        title of the page
  --nolinks       no links on the page
  --hintro file   use this file as the start of the page
  --houtro file   use this file as the end of the page
  -o file         write to a file
  -R              with -L: write 00Tree.html where the levels end, and go on there

  --opt-toggle    an option given twice is off again
  --help, --version
";

pub fn text() -> String {
	format!("{USAGE}\n{OPTIONS}")
}

pub fn version() -> String {
	format!("{}\n", name())
}

pub fn name() -> String {
	format!("tree (dsh-cmds {}), with the options of tree 2.3.2", env!("CARGO_PKG_VERSION"))
}
