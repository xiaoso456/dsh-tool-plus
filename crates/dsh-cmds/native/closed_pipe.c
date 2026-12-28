#include <errno.h>
#include <process.h>
#include <stdio.h>

/* What a shell reports for a program that SIGPIPE ended. */
#define ENDED_BY_CLOSED_PIPE (128 + 13)

size_t dsh_fwrite(const void *data, size_t size, size_t count, FILE *file)
{
	const size_t written = fwrite(data, size, count, file);
	if (written != count && errno == EPIPE)
		_exit(ENDED_BY_CLOSED_PIPE);
	return written;
}
