/**
 * TEMPORARY, Windows only: `cmd //c dir` and `taskkill //F //IM x`.
 *
 * Models write the switches of Windows programs with two slashes, because Git
 * Bash turns `//c` into `/c` on its way to a native program. The embedded shell
 * passes it on as written: `cmd` then opens a prompt instead of running the
 * command, and `taskkill` rejects the option. The place to fix that is where the
 * shell starts a program, which is upstream's; until it does, these commands get
 * a function. How to remove it: `docs/reference/windows-paths.md` §6.
 * @module @xiaoso/dsh-tool-plus/bash/double-slash
 */

/** The functions this module defines: the programs models were seen to call this way. */
export const DOUBLE_SLASH_FUNCTIONS: readonly string[] = process.platform === 'win32' ? ['cmd', 'taskkill', 'tasklist'] : []

/**
 * Only a call whose first argument is such a switch is touched, so `cmd /c echo
 * //x` keeps its text. As in Git Bash, an argument with a further slash is a
 * network path and stays. The local is prefixed: one that shadows an exported
 * variable would reach the program with its new value.
 */
function definition(name: string): string {
  return `${name}() {
  if [[ \${1-} == //?* && $1 != //*/* ]]; then
    local __tool_plus_arg
    for __tool_plus_arg in "$@"; do
      shift
      [[ $__tool_plus_arg == //?* && $__tool_plus_arg != //*/* ]] && __tool_plus_arg=\${__tool_plus_arg#/}
      set -- "$@" "$__tool_plus_arg"
    done
  fi
  command ${name} "$@"
}`
}

/** The definitions as one string for the shell to source; undefined where there are none. */
export function doubleSlashSnippet(): string | undefined {
  return DOUBLE_SLASH_FUNCTIONS.length === 0 ? undefined : DOUBLE_SLASH_FUNCTIONS.map(definition).join('\n')
}
