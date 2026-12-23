/**
 * The one way this plugin hands a path or argument to a shell.
 * @module @xiaoso/dsh-tool-plus/bash/shell-quote
 */

/** Quote one POSIX shell word; a plainly safe word stays readable. */
export function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value
  return `'${value.replace(/'/g, "'\\''")}'`
}
