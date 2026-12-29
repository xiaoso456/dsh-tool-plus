/**
 * Bash session init script: the user-editable seam that runs once per shell
 * creation, after the user's rc snapshot and before the command.
 *
 * What depends on the machine reaches the script through the environment
 * ({@link initScriptSetup}); nothing of it is written into the script itself, so
 * one default works everywhere.
 * @module @xiaoso/dsh-tool-plus/bash/init-script
 */

import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { resolveWindowsTempDir } from '../shared/windows-tmp-path.ts'
import { quoteShellArg } from './shell-quote.ts'
import { type GitBashDirs, resolveGitBashDirs } from './windows-shell.ts'

/** Env var that carries the platform-specific PATH prefix into the shell. */
export const INIT_PATH_PREFIX_ENV = 'TOOL_PLUS_PATH_PREFIX'

/** Directory (under $DSH_HOME) of the default user script. */
const INIT_DIR = 'tool-plus'
const INIT_FILE = 'bash-init.sh'

/** Env var that carries the Windows temp directory into the shell; absent elsewhere. */
export const INIT_TEMP_DIR_ENV = 'TOOL_PLUS_TMP'

/** Env var that carries the path of Git's own program into the shell; absent where there is none to name. */
export const INIT_GIT_ENV = 'TOOL_PLUS_GIT'

/**
 * Built-in default script, shown by the settings dialog and sourced whenever no
 * user copy exists. It holds what this plugin does to a shell and has no switch
 * of its own for, so the user can read, change or delete it; its comments are
 * written for them.
 *
 * Deliberately platform-neutral: the Windows-only parts are driven by
 * {@link INIT_PATH_PREFIX_ENV}, {@link INIT_TEMP_DIR_ENV} and {@link INIT_GIT_ENV}, which only a
 * Windows host sets. Why `cd`, `cmd` and `curl` need help: `docs/reference/windows-paths.md` §4, §6.
 *
 * Git's own program completes `PATH` for ssh and its hooks only while `MSYSTEM` is unset, so with
 * one inherited (DSH started from Git Bash) `git` stays with the launcher.
 *
 * `function name {`, not `name() {`: with an alias of that name the latter does
 * not parse. The locals are prefixed because one that shadows an exported
 * variable would reach the program with its new value.
 */
export const DEFAULT_INIT_SCRIPT = [
  '# Tool Plus · bash 初始化：每次建 shell 时执行（rc 之后、命令之前），出错不中断。',
  '# 日志与编辑入口：设置 → Tool Plus → Bash；保存后生成本文件的个人副本，删掉即回到内置默认。',
  '# 不需要哪一段，直接删掉即可；【1】到【5】只在 Windows 上生效，其它平台自动跳过。',
  '',
  '# 【1】优先用真正的 Git Bash',
  '# 不处理的话，命令里写 bash 会先找到 System32 里的 WSL 启动器。',
  'if [ -n "${TOOL_PLUS_PATH_PREFIX:-}" ]; then export PATH="${TOOL_PLUS_PATH_PREFIX}${PATH}"; fi',
  '',
  'if [ -n "${TOOL_PLUS_TMP:-}" ]; then',
  '  # 【2】让 cd、pushd 认识 /tmp',
  '  # 其它命令会把 /tmp 当成系统临时目录，只有 cd 和 pushd 不会，于是 cd /tmp/x 报目录不存在，',
  '  # 后面的命令就留在原目录里执行。这里先把 /tmp 换成真实目录，再交给原来的 cd。',
  '  # 含 .. 的路径不处理；你自己定义过 cd 或 pushd 时用你的。',
  '  function __tool_plus_tmp_args {',
  '    local __tool_plus_arg',
  '    __tool_plus_args=()',
  '    for __tool_plus_arg in "$@"; do',
  '      case $__tool_plus_arg in',
  '        */../* | */..) ;;',
  '        /tmp | /tmp/*) __tool_plus_arg="${TOOL_PLUS_TMP:-/tmp}${__tool_plus_arg#/tmp}" ;;',
  '      esac',
  '      __tool_plus_args+=("$__tool_plus_arg")',
  '    done',
  '  }',
  '  declare -F cd >/dev/null || function cd { __tool_plus_tmp_args "$@"; builtin cd "${__tool_plus_args[@]}"; }',
  '  declare -F pushd >/dev/null || function pushd { __tool_plus_tmp_args "$@"; builtin pushd "${__tool_plus_args[@]}"; }',
  '',
  '  # 【3】让 cmd //c、taskkill //F、tasklist //FI 能用',
  '  # Git Bash 里要写两条斜杠，这里的 shell 却会原样传过去：cmd 不执行命令，taskkill 报参数错误。',
  '  # 只有第一个参数是双斜杠开关时才改成单斜杠；//server/share 这类网络路径不动。',
  '  function __tool_plus_switch_args {',
  '    local __tool_plus_arg',
  '    __tool_plus_args=("$@")',
  '    [[ ${1-} == //?* && $1 != //*/* ]] || return 0',
  '    __tool_plus_args=()',
  '    for __tool_plus_arg in "$@"; do',
  '      [[ $__tool_plus_arg == //?* && $__tool_plus_arg != //*/* ]] && __tool_plus_arg=${__tool_plus_arg#/}',
  '      __tool_plus_args+=("$__tool_plus_arg")',
  '    done',
  '  }',
  '  declare -F cmd >/dev/null || function cmd { __tool_plus_switch_args "$@"; command cmd "${__tool_plus_args[@]}"; }',
  '  declare -F taskkill >/dev/null || function taskkill { __tool_plus_switch_args "$@"; command taskkill "${__tool_plus_args[@]}"; }',
  '  declare -F tasklist >/dev/null || function tasklist { __tool_plus_switch_args "$@"; command tasklist "${__tool_plus_args[@]}"; }',
  '',
  '  # 【4】让 curl -o /dev/null 能用',
  '  # curl 是 Windows 程序，不认识 /dev/null：请求成功也返回 23，&& 后面的命令不再执行；',
  '  # 当前盘上有 dev 目录时还会写出一个真文件。这里换成 Windows 的 NUL。',
  '  function __tool_plus_null_args {',
  '    local __tool_plus_arg',
  '    __tool_plus_args=()',
  '    for __tool_plus_arg in "$@"; do',
  '      case $__tool_plus_arg in',
  '        /dev/null | -*o/dev/null) __tool_plus_arg="${__tool_plus_arg%/dev/null}NUL" ;;',
  '      esac',
  '      __tool_plus_args+=("$__tool_plus_arg")',
  '    done',
  '  }',
  '  declare -F curl >/dev/null || function curl { __tool_plus_null_args "$@"; command curl "${__tool_plus_args[@]}"; }',
  'fi',
  '',
  'if [ -n "${TOOL_PLUS_GIT:-}" ]; then',
  '  # 【5】让 git 启动快一点',
  '  # PATH 里的 git.exe 只负责转发，每次要多开一个进程。这里直接启动真正的 git；找不到时照旧。',
  '  declare -F git >/dev/null || function git {',
  '    if [[ -z ${MSYSTEM:-} && -x ${TOOL_PLUS_GIT:-} ]]; then "$TOOL_PLUS_GIT" "$@"; else command git "$@"; fi',
  '  }',
  'fi',
  '',
  '# 【6】让别名可以使用',
  '# 不处理的话，alias ll="ls -l" 只会存下来，执行 ll 仍然报找不到命令。',
  'shopt -s expand_aliases',
  '',
  '# 自己的 export / alias 写在下面，同名的以后写的为准：',
  '# export EDITOR=vim',
].join('\n')

/** The functions the built-in script defines on this machine; they only pass a call on. */
export const DEFAULT_INIT_FUNCTIONS: readonly string[] = process.platform === 'win32'
  ? [...DEFAULT_INIT_SCRIPT.matchAll(/\bfunction (\S+) \{/g)].map(match => match[1]!)
  : []

/** Default script path: $DSH_HOME/tool-plus/bash-init.sh. */
export function defaultInitScriptPath(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.DSH_HOME?.trim() || path.join(os.homedir(), '.dsh')
  return path.join(home, INIT_DIR, INIT_FILE)
}

/** State of the init script as the settings row and the shell both need it. */
export interface InitScriptInfo {
  /** Whether the script is sourced at all (config bashInitEnabled). */
  enabled: boolean
  /** Absolute path of the user copy (may not exist). */
  path: string
  /** Which content a shell would source right now. */
  source: 'user' | 'default'
  /** Content a shell would source right now. */
  content: string
  /** Whether the user copy exists on disk. */
  exists: boolean
  /** Read failure of an existing user copy, if any. */
  error?: string
}

/**
 * Read the effective init script. A missing user copy falls back to the
 * built-in default; an unreadable one keeps the default and reports why.
 */
export function readInitScript(
  env: NodeJS.ProcessEnv = process.env,
  enabled = true,
): InitScriptInfo {
  const scriptPath = defaultInitScriptPath(env)
  try {
    const content = fs.readFileSync(scriptPath, 'utf8')
    return { enabled, path: scriptPath, source: 'user', content, exists: true }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    return {
      enabled,
      path: scriptPath,
      source: 'default',
      content: DEFAULT_INIT_SCRIPT,
      exists: false,
      error: code === 'ENOENT' ? undefined : String(err),
    }
  }
}

/** Last resolved install; see {@link gitInstall}. */
let cachedGitInstall: {
  env: NodeJS.ProcessEnv
  whereGit: (() => string | undefined) | undefined
  value: GitBashDirs | undefined
} | undefined

/**
 * The machine's Git Bash install.
 *
 * `where git` costs ~100ms on Windows and `executeBash` asks for this on every
 * command, so remember the last lookup. The key is argument identity: a caller
 * passing a fresh `env` (tests) still gets a fresh probe.
 */
function gitInstall(env: NodeJS.ProcessEnv, whereGit?: () => string | undefined): GitBashDirs | undefined {
  if (cachedGitInstall?.env !== env || cachedGitInstall.whereGit !== whereGit) {
    cachedGitInstall = { env, whereGit, value: resolveGitBashDirs(env, whereGit) }
  }
  return cachedGitInstall.value
}

const forwardSlashes = (file: string): string => file.replace(/\\/g, '/')

/**
 * Platform-specific PATH prefix, ending with the platform separator.
 *
 * Windows only: the real Git Bash directories (issue #5). POSIX returns an
 * empty string, which makes the default script's guard a no-op.
 */
export function computePathPrefix(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  whereGit?: () => string | undefined,
): string {
  if (platform !== 'win32') return ''
  const dirs = gitInstall(env, whereGit)
  if (!dirs) return ''
  return [dirs.bin, dirs.usrBin].filter(dir => dir !== undefined).map(dir => `${forwardSlashes(dir)};`).join('')
}

/** What the script printed to stderr the last time a shell ran it; the settings row shows it. One file per script. */
export function initLogPath(scriptPath: string = defaultInitScriptPath()): string {
  const id = createHash('sha256').update(scriptPath).digest('hex').slice(0, 12)
  return path.join(os.tmpdir(), `tool-plus-bash-init-${id}.log`)
}

/**
 * The line appended to the shell snapshot. Errors go to the log, replacing those
 * of the previous shell so a fixed script stops looking broken, and never
 * abort the session: `|| true` keeps a broken user script from turning every
 * command into a failure (the settings dialog's 试运行 is where errors surface).
 */
export function buildInitSourceLine(
  scriptPath: string,
  logPath: string = initLogPath(),
): string {
  return `source ${quoteShellArg(scriptPath)} 2>${quoteShellArg(logPath)} || true`
}

/** Cache file the built-in default is materialized to when no user copy exists. */
function defaultInitCachePath(): string {
  return path.join(os.tmpdir(), 'tool-plus-init-default.sh')
}

/**
 * Path a shell should actually source: the user copy when it exists, otherwise
 * a materialized copy of the built-in default.
 *
 * Native snapshot sourcing takes a path, not a string, so the default has to
 * live on disk somewhere; keeping it in the temp dir means nothing is written
 * next to the user's config and a deleted user copy still gets the default.
 * @returns the path to source, or undefined when the default cannot be written.
 */
function materializeInitScript(scriptPath: string): string | undefined {
  try {
    if (fs.statSync(scriptPath).isFile()) return scriptPath
  } catch {
    // missing user copy: fall through to the materialized default
  }
  const cachePath = defaultInitCachePath()
  try {
    if (fs.readFileSync(cachePath, 'utf8') === DEFAULT_INIT_SCRIPT) return cachePath
  } catch {
    // missing or unreadable cache: rewrite below
  }
  try {
    fs.writeFileSync(cachePath, DEFAULT_INIT_SCRIPT, { mode: 0o600 })
    return cachePath
  } catch {
    return undefined
  }
}


/** What one shell creation needs from the init-script feature. */
export interface InitScriptSetup {
  /** Snapshot line that sources the script; absent when the feature is off. */
  sourceLine?: string
  /** Session env the default script consumes; empty when nothing applies. */
  env: Record<string, string>
}

/** What the built-in script reads about this machine; empty on POSIX. */
export function initScriptEnv(): Record<string, string> {
  if (process.platform !== 'win32') return {}
  const prefix = computePathPrefix()
  const git = gitInstall(process.env)?.git
  return {
    ...(prefix.length > 0 ? { [INIT_PATH_PREFIX_ENV]: prefix } : {}),
    ...(git !== undefined ? { [INIT_GIT_ENV]: forwardSlashes(git) } : {}),
    [INIT_TEMP_DIR_ENV]: forwardSlashes(resolveWindowsTempDir()).replace(/\/+$/, ''),
  }
}

/**
 * Resolve the init-script wiring for one shell: the line that sources it and
 * the platform env its default content consumes (see {@link initScriptEnv}).
 * Off means neither, so switching it off cannot leave a changed PATH behind.
 */
export function initScriptSetup(enabled: boolean): InitScriptSetup {
  if (!enabled) return { env: {} }
  const sourceable = materializeInitScript(defaultInitScriptPath())
  return {
    ...(sourceable !== undefined ? { sourceLine: buildInitSourceLine(sourceable) } : {}),
    env: initScriptEnv(),
  }
}

