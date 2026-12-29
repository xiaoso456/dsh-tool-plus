/*
 * What xxd needs of Unix, for Windows. It includes this file like any other
 * header, so its source stays as it is.
 */
#ifndef DSH_XXD_UNISTD_H
#define DSH_XXD_UNISTD_H

/* The headers of the system come first, as the names below would break them. */
#include <ctype.h>
#include <fcntl.h>
#include <io.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define STDOUT_FILENO 1

/* A long has 32 bits here, which is not enough for places in files over 2 GB. */
int dsh_seek(FILE *file, __int64 offset, int origin);
int dsh_print_offset(char *text, const char *format, unsigned __int64 offset);
#define long __int64
#undef ULONG_MAX
#define ULONG_MAX _UI64_MAX
#define strtol _strtoi64
#define strtoul _strtoui64
#define ftell _ftelli64
#define fseek dsh_seek
#define sprintf dsh_print_offset

/* Unix cuts codes to 8 bits. Git Bash takes -1 for a command that is missing. */
#define exit(code) exit((code) & 0xff)

/* No signal ends a program whose reader has gone, as in `xxd x | head`. */
int dsh_written(int result);
int dsh_fprintf(FILE *file, const char *format, ...);
#define putc(c, file) dsh_written(putc(c, file))
#define fputs(text, file) dsh_written(fputs(text, file))
#define fprintf dsh_fprintf
#define fflush(file) dsh_written(fflush(file))
#define fclose(file) dsh_written(fclose(file))

#endif
