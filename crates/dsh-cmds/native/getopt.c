/*
 * getopt_long() with the behaviour command lines rely on: options and names in
 * any order, `--` ends the options, `--name=value`, `-abc`, and a long name cut
 * short as long as it is clear which one is meant.
 */
#include "getopt.h"

#include <stdio.h>
#include <string.h>

char *optarg = NULL;
int optind = 1;

/* Where the next letter of a cluster such as `-dck` is. */
static const char *cluster = "";
/* argv[first_name .. end_names) are names that were passed over. */
static int first_name = 1;
static int end_names = 1;

static void rotate(char **argv, int from, int middle, int to)
{
	while (middle > from && to > middle) {
		char *moved = argv[middle];
		memmove(argv + from + 1, argv + from, (size_t)(middle - from) * sizeof(*argv));
		argv[from] = moved;
		from++;
		middle++;
	}
}

/* Move the options read since then before the names that were passed over. */
static void settle(char **argv)
{
	if (first_name < end_names && end_names < optind) {
		rotate(argv, first_name, end_names, optind);
		first_name += optind - end_names;
	} else if (first_name >= end_names) {
		first_name = optind;
	}
	end_names = optind;
}

static int is_option(const char *arg)
{
	return arg[0] == '-' && arg[1] != '\0';
}

static const struct option *find_long(const struct option *options, const char *name, size_t length, int *ambiguous)
{
	const struct option *found = NULL;
	*ambiguous = 0;
	for (; options->name != NULL; options++) {
		if (strncmp(options->name, name, length) != 0)
			continue;
		if (strlen(options->name) == length) {
			*ambiguous = 0;
			return options;
		}
		if (found != NULL && (found->val != options->val || found->has_arg != options->has_arg))
			*ambiguous = 1;
		found = options;
	}
	return found;
}

static int read_long(int argc, char **argv, const struct option *options, int *index)
{
	const char *name = argv[optind] + 2;
	const size_t length = strcspn(name, "=");
	int ambiguous;
	const struct option *option = find_long(options, name, length, &ambiguous);

	optind++;
	if (option == NULL || ambiguous) {
		fprintf(stderr, "%s: %s option '--%.*s'\n", argv[0], ambiguous ? "ambiguous" : "unrecognized", (int)length, name);
		return '?';
	}
	if (name[length] == '=') {
		if (option->has_arg == no_argument) {
			fprintf(stderr, "%s: option '--%s' doesn't allow an argument\n", argv[0], option->name);
			return '?';
		}
		optarg = (char *)name + length + 1;
	} else if (option->has_arg == required_argument) {
		if (optind >= argc) {
			fprintf(stderr, "%s: option '--%s' requires an argument\n", argv[0], option->name);
			return '?';
		}
		optarg = argv[optind++];
	}
	if (index != NULL)
		*index = (int)(option - options);
	if (option->flag != NULL) {
		*option->flag = option->val;
		return 0;
	}
	return option->val;
}

static int read_short(int argc, char **argv, const char *options)
{
	const char letter = *cluster++;
	const char *known = letter == ':' ? NULL : strchr(options, letter);

	if (*cluster == '\0')
		optind++;
	if (known == NULL) {
		fprintf(stderr, "%s: invalid option -- '%c'\n", argv[0], letter);
		return '?';
	}
	if (known[1] != ':')
		return letter;
	if (*cluster != '\0') {
		optarg = (char *)cluster;
		optind++;
	} else if (optind < argc) {
		optarg = argv[optind++];
	} else {
		fprintf(stderr, "%s: option requires an argument -- '%c'\n", argv[0], letter);
		cluster = "";
		return '?';
	}
	cluster = "";
	return letter;
}

int getopt_long(int argc, char *const *const_argv, const char *short_options,
		const struct option *long_options, int *long_index)
{
	/* The declaration promises more than the real one keeps: it reorders too. */
	char **argv = (char **)const_argv;

	optarg = NULL;
	if (optind == 0) {
		optind = first_name = end_names = 1;
		cluster = "";
	}
	if (*cluster != '\0')
		return read_short(argc, argv, short_options);

	settle(argv);
	while (optind < argc && !is_option(argv[optind]))
		optind++;
	end_names = optind;

	if (optind < argc && strcmp(argv[optind], "--") == 0) {
		optind++;
		if (first_name < end_names) {
			rotate(argv, first_name, end_names, optind);
			first_name++;
		} else {
			first_name = optind;
		}
		optind = first_name;
		return -1;
	}
	if (optind >= argc) {
		optind = first_name;
		return -1;
	}
	if (argv[optind][1] == '-')
		return read_long(argc, argv, long_options, long_index);
	cluster = argv[optind] + 1;
	return read_short(argc, argv, short_options);
}
