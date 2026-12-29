#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <stdlib.h>

/* The C library would write "\r\n" for every "\n". */
void dsh_keep_line_ends(void)
{
	(void)_setmode(_fileno(stdout), _O_BINARY);
	(void)_setmode(_fileno(stderr), _O_BINARY);
}

/* The same for files that are opened without saying what they are. */
void dsh_keep_line_ends_in_files(void)
{
	(void)_set_fmode(_O_BINARY);
}
