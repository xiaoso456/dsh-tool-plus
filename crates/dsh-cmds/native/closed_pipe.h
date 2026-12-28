/*
 * Included before every source of zstd's command line on Windows, where no
 * signal ends a program whose reader has gone, as in `zstdcat x.zst | head`.
 */
#ifndef DSH_CLOSED_PIPE_H
#define DSH_CLOSED_PIPE_H

#include <stdio.h>

size_t dsh_fwrite(const void *data, size_t size, size_t count, FILE *file);
#define fwrite dsh_fwrite

#endif
