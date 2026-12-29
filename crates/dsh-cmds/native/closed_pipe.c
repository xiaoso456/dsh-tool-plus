#include <errno.h>
#include <process.h>
#include <stdio.h>
#include <stdlib.h>
#include <windows.h>

/* What a shell reports for a program that SIGPIPE ended. */
#define ENDED_BY_CLOSED_PIPE (128 + 13)

static void end_if_pipe_is_closed(void)
{
	/* The C library has no number of its own for the second one. */
	if (errno == EPIPE || _doserrno == ERROR_NO_DATA)
		_exit(ENDED_BY_CLOSED_PIPE);
}

/* `result` is less than zero if something was not written. */
int dsh_written(int result)
{
	if (result < 0)
		end_if_pipe_is_closed();
	return result;
}

size_t dsh_fwrite(const void *data, size_t size, size_t count, FILE *file)
{
	const size_t written = fwrite(data, size, count, file);
	if (written != count)
		end_if_pipe_is_closed();
	return written;
}
