/**
 * Which shell builtins come from where — the static half of the command panel.
 *
 * Every name here ships **inside `@oh-my-pi/pi-natives`** (`omp-shell` +
 * `omp-builtins`), so the panel calls all of them 插件内置:
 *
 *  - `PLUGIN_ADDED_COMMANDS`: reserved for any plugin-added builtins (empty
 *    since upgrading to official `@oh-my-pi/pi-natives@19.6.0`).
 *  - `OMP_UTILITY_COMMANDS` / `OMP_PROCESS_COMMANDS`: upstream oh-my-pi's
 *    `omp-builtins` in-process utilities and process builtins.
 *  - everything else that `compgen -b` reports: `omp-shell`'s core bash/zsh
 *    builtin set (59 commands).
 * @module @xiaoso/dsh-tool-plus/bash/builtin-commands
 */

import { DSH_CMDS_COMMANDS } from './dsh-cmds.ts'

/** Where one builtin's implementation lives. */
export type BuiltinOrigin = 'new' | 'omp' | 'bash'

/** Plugin-added commands provided by `@xiaoso/dsh-tool-plus-cmds`. */
export const PLUGIN_ADDED_COMMANDS: readonly string[] = DSH_CMDS_COMMANDS

/** Upstream in-process utilities (`omp-builtins`). */
export const OMP_UTILITY_COMMANDS: readonly string[] = [
  'ast_grep', 'awk', 'b2sum', 'base32', 'base64', 'basename', 'cat', 'cksum',
  'cmp', 'column', 'comm', 'cp', 'combine', 'cut', 'date', 'dd', 'df', 'diff',
  'direnv', 'dirname', 'du', 'entr', 'env', 'fd', 'file', 'find', 'flock',
  'fold', 'fswatch', 'grep', 'head', 'hostname', 'ifne', 'isutf8', 'jq', 'ln',
  'ls', 'lsof', 'md5', 'md5sum', 'mkdir', 'mktemp', 'mv', 'nl', 'nproc', 'od',
  'open', 'paste', 'perl', 'printenv', 'readlink', 'realpath', 'rg', 'rm',
  'rmdir', 'rsync', 'say', 'sd', 'sed', 'seq', 'setsid', 'sha1sum',
  'sha224sum', 'sha256sum', 'sha384sum', 'sha512sum', 'shasum', 'sort',
  'sponge', 'start', 'stat', 'strings', 'tac', 'tail', 'tar', 'tee', 'time',
  'touch', 'tr', 'truncate', 'ts', 'uname', 'uniq', 'uptime', 'watchexec',
  'wc', 'which', 'whoami', 'xargs', 'xdg-open', 'yes',
]

/** Upstream process builtins (`omp-builtins`). */
export const OMP_PROCESS_COMMANDS: readonly string[] = [
  'nohup', 'pgrep', 'pidwait', 'pkill', 'ps', 'sleep', 'timeout', 'top',
]

/** All upstream `omp-builtins` candidates (utilities + process builtins). */
export const OMP_BUILTIN_CANDIDATES: readonly string[] = [
  ...OMP_UTILITY_COMMANDS,
  ...OMP_PROCESS_COMMANDS,
]

const NEW = new Set(PLUGIN_ADDED_COMMANDS)
const OMP = new Set(OMP_BUILTIN_CANDIDATES)

/**
 * Classify one name reported by the shell.
 * @param name - the command name as the shell spells it.
 * @returns which layer registered it.
 */
export function builtinOrigin(name: string): BuiltinOrigin {
  if (NEW.has(name)) return 'new'
  if (OMP.has(name)) return 'omp'
  return 'bash'
}

/** Core `omp-shell` builtins (`compgen -b`), `omp-builtins` commands, and `@xiaoso/dsh-tool-plus-cmds`. */
export const KNOWN_BUILTIN_COUNT = 59 + PLUGIN_ADDED_COMMANDS.length + OMP_BUILTIN_CANDIDATES.length
