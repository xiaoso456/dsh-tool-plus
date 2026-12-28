/* getopt_long() for compilers whose C library has none (MSVC), as `xz` uses it. */
#ifndef DSH_GETOPT_H
#define DSH_GETOPT_H

#define no_argument 0
#define required_argument 1
#define optional_argument 2

struct option {
	const char *name;
	int has_arg;
	int *flag;
	int val;
};

extern char *optarg;
/* The next argument to look at. Setting it to 0 starts over with other arguments. */
extern int optind;

int getopt_long(int argc, char *const *argv, const char *short_options,
		const struct option *long_options, int *long_index);

#endif
