#include <fcntl.h>
#include <io.h>
#include <stdio.h>

/* The C library would write "\r\n" for every "\n". */
void dsh_keep_line_ends(void)
{
	(void)_setmode(_fileno(stdout), _O_BINARY);
	(void)_setmode(_fileno(stderr), _O_BINARY);
}
