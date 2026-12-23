
/** Quote one argument for use in a POSIX shell command. */
export function quotePosixArgument(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}
