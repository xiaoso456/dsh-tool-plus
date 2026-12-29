#include <io.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <windows.h>

/* Seeking in a pipe seems to work on Windows, but does nothing. */
int dsh_seek(FILE *file, __int64 offset, int origin)
{
	if (GetFileType((HANDLE)_get_osfhandle(_fileno(file))) != FILE_TYPE_DISK)
		return -1;
	return _fseeki64(file, offset, origin);
}

int dsh_written(int result);

int dsh_fprintf(FILE *file, const char *format, ...)
{
	va_list values;
	va_start(values, format);
	const int written = vfprintf(file, format, values);
	va_end(values);
	return dsh_written(written);
}

/* `format` is "%08lx:" or "%08lu:", which take 32 bits here. */
int dsh_print_offset(char *text, const char *format, unsigned __int64 offset)
{
	return sprintf(text, strchr(format, 'u') != NULL ? "%08llu:" : "%08llx:", offset);
}
