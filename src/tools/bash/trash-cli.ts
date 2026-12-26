/**
 * rmSafe: rm 命令的回收站重定义核心。
 *
 * 参数解析与行为语义对齐 Linux 上的 GNU coreutils rm（tests/rm/ 用例移植），差异：
 * - 删除目标 = 系统回收站（trash 包），非永久删除；
 * - `-i`/`-I`/`--interactive[=WHEN]` 接受但忽略交互（直接进回收站）；
 * - verbose 只输出顶层项（trash 是原子移动，不递归输出子项）；
 * - `rm 链接/` 只删链接本身，GNU 带 -r 时会清空链接指向的目录。
 *
 * 保护语义（r-root / r-4 移植）：默认 --preserve-root 拒绝 `/` 及其同义词
 * （`//`、`///`、realpath 后是根目录的路径）；拒绝 `.` / `..` 结尾的路径。
 *
 * 本模块零外部依赖（trash 包在 trash-cli-main.ts 入口动态加载），
 * 便于单测注入 fake trash。
 * @module @xiaoso/dsh-tool-plus/bash/trash-cli
 */
import * as fs from 'node:fs'
import { normalizeWindowsPathAlias } from '../shared/windows-path-alias.ts'

/** 解析后的 rm 参数。 */
export interface ParsedRmArgs {
  recursive: boolean
  force: boolean
  interactive: boolean
  verbose: boolean
  dir: boolean
  /** --preserve-root（默认开启，对齐 GNU rm）。 */
  preserveRoot: boolean
  /** --one-file-system（接受并忽略：trash 原子移动无递归遍历）。 */
  oneFileSystem: boolean
  paths: string[]
  error?:
    | { kind: 'missing-operand' }
    | { kind: 'invalid-option'; option: string }
    | { kind: 'unrecognized-option'; option: string }
    | { kind: 'invalid-argument'; option: string; value: string }
    | { kind: 'option-argument'; option: string }
}

const SHORT_OPTIONS: Record<string, keyof Omit<ParsedRmArgs, 'paths' | 'error'>> = {
  r: 'recursive',
  R: 'recursive',
  f: 'force',
  i: 'interactive',
  I: 'interactive',
  v: 'verbose',
  d: 'dir',
}

const LONG_OPTIONS: Record<string, { field: keyof Omit<ParsedRmArgs, 'paths' | 'error'>; value: boolean }> = {
  '--recursive': { field: 'recursive', value: true },
  '--force': { field: 'force', value: true },
  '--interactive': { field: 'interactive', value: true },
  '--verbose': { field: 'verbose', value: true },
  '--dir': { field: 'dir', value: true },
  '--preserve-root': { field: 'preserveRoot', value: true },
  '--no-preserve-root': { field: 'preserveRoot', value: false },
  '--one-file-system': { field: 'oneFileSystem', value: true },
}

/** --interactive=WHEN 的合法取值（GNU rm 语义）。 */
const INTERACTIVE_WHEN = new Set(['once', 'always', 'never'])

/**
 * 解析 rm 风格参数（coreutils rm 语义）：
 * - 短选项支持组合（`-rf`），`-r`/`-R`/`--recursive` 等价，`-i`/`-I` 等价；
 * - `--` 结束符后全部视为路径（允许 `-` 开头的文件名）；
 * - `--interactive[=once|always|never]` 接受（回收站模式忽略交互）；
 * - 未知短选项 → invalid-option，未知长选项 → unrecognized-option；
 * - 无路径 → missing-operand；带 -f 时不算错（f-1），脚本里变量为空就会这样调用。
 */
export function parseRmArgs(argv: string[]): ParsedRmArgs {
  const parsed: ParsedRmArgs = {
    recursive: false,
    force: false,
    interactive: false,
    verbose: false,
    dir: false,
    preserveRoot: true,
    oneFileSystem: false,
    paths: [],
  }
  let afterDoubleDash = false
  for (const arg of argv) {
    if (afterDoubleDash) {
      parsed.paths.push(arg)
      continue
    }
    if (arg === '--') {
      afterDoubleDash = true
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      const name = eq >= 0 ? arg.slice(0, eq) : arg
      const value = eq >= 0 ? arg.slice(eq + 1) : undefined
      // GNU 测试内部选项（模拟 tty 输入）；我们无交互，接受并忽略。
      if (name === '---presume-input-tty') continue
      const flag = LONG_OPTIONS[name]
      if (flag === undefined) {
        parsed.error = { kind: 'unrecognized-option', option: name }
        return parsed
      }
      if (value !== undefined) {
        if (name === '--interactive') {
          if (!INTERACTIVE_WHEN.has(value)) {
            parsed.error = { kind: 'invalid-argument', option: name, value }
            return parsed
          }
          parsed.interactive = true
        } else if (name === '--preserve-root') {
          if (value === 'all') {
            parsed.preserveRoot = true
          } else {
            parsed.error = { kind: 'invalid-argument', option: name, value }
            return parsed
          }
        } else {
          parsed.error = { kind: 'option-argument', option: name }
          return parsed
        }
      } else {
        parsed[flag.field] = flag.value
      }
      continue
    }
    if (arg.startsWith('-') && arg.length > 1) {
      for (const ch of arg.slice(1)) {
        const flag = SHORT_OPTIONS[ch]
        if (flag === undefined) {
          parsed.error = { kind: 'invalid-option', option: ch }
          return parsed
        }
        parsed[flag] = true
      }
      continue
    }
    parsed.paths.push(arg)
  }
  if (parsed.paths.length === 0 && !parsed.force) {
    parsed.error = { kind: 'missing-operand' }
  }
  return parsed
}

/** trash 层与 IO 依赖（单测注入 fake）。 */
export interface TrashCliDeps {
  /** `trash` 包的默认导出。 */
  trash: (paths: string[], options: { glob: false }) => Promise<void>
  /** lstat 语义：链接本身存在即可删；返回 null = 不存在。 */
  lstat: (p: string) => Promise<{ isDirectory: boolean } | null>
  /** stat 语义（跟随链接）：dev/ino 用于根目录判定（GNU preserve-root 的比较方式）；失败返回 null。 */
  stat: (p: string) => Promise<{ dev: number; ino: number; isDirectory: boolean } | null>
  /** 目录里有没有东西；读不了就抛错。 */
  isEmptyDirectory: (p: string) => Promise<boolean>
  stdout: (s: string) => void
  stderr: (s: string) => void
  exit: (code: number) => void
  /** rename 探测（默认实现 fs.rename 到同目录临时名再改回）。返回 errno 码或 null（可移动）。 */
  probeRename?: (from: string, to: string) => Promise<string | null>
}

/** 每次交给 trash 的路径数。它把收到的路径两两比较，两千个一起给要几十秒。 */
const TRASH_BATCH = 100

/**
 * 把路径原样送进回收站。
 *
 * `glob: false` 不能省：通配符 shell 已经展开过，trash 默认会再展开一次，
 * `app/[id]` 就会连带删掉 `app/i` 和 `app/d`。
 *
 * 一批失败不影响其余各批，最后抛出第一个错误。
 */
async function recycle(paths: string[], trash: TrashCliDeps['trash']): Promise<void> {
  const errors: unknown[] = []
  for (let start = 0; start < paths.length; start += TRASH_BATCH) {
    try {
      await trash(paths.slice(start, start + TRASH_BATCH), { glob: false })
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length > 0) throw errors[0]
}

/** 路径以分隔符结尾，即调用方说它是目录。 */
const TRAILING_SEPARATORS = process.platform === 'win32' ? /[\\/]+$/ : /\/+$/

/**
 * 文件系统该收到的路径：换成原生写法并去掉尾部斜杠，否则 `链接/` 会指到链接的目标。
 * 去掉后只剩空串或盘符的是根目录，保持原样。
 */
function fileSystemPath(authored: string): string {
  const native = normalizeWindowsPathAlias(authored)
  const bare = native.replace(TRAILING_SEPARATORS, '')
  return bare === '' || /^[a-zA-Z]:$/.test(bare) ? native : bare
}

/**
 * 这一项为什么不能删，null = 可以删。措辞与 GNU 一致。
 * 带尾部斜杠的必须是目录或指向目录的链接；-d 只收空目录。
 */
async function refusal(
  authored: string,
  p: string,
  found: { isDirectory: boolean },
  options: { recursive: boolean; dir: boolean },
  deps: TrashCliDeps,
): Promise<{ reason: string; missing?: boolean } | null> {
  if (!found.isDirectory) {
    if (!TRAILING_SEPARATORS.test(authored)) return null
    const target = await deps.stat(p)
    if (target === null) return { reason: 'No such file or directory', missing: true }
    // GNU 把 ENOTDIR 也当作“没有这个文件”，所以 -f 下同样不出声。
    return target.isDirectory ? null : { reason: 'Not a directory', missing: true }
  }
  if (options.recursive) return null
  if (!options.dir) return { reason: 'Is a directory' }
  try {
    return await deps.isEmptyDirectory(p) ? null : { reason: 'Directory not empty' }
  } catch {
    return { reason: 'Permission denied' }
  }
}

/** 规范化 verbose 输出的目录尾部斜杠（`a///` → `a/`，对齐 rm）。 */
function normalizeTrailingSlash(p: string): string {
  return p.replace(/[\\/]+$/, '/')
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 路径规范化后以 `.` 或 `..` 结尾（r-4 移植：拒绝删除）。 */
function isDotOrDotDot(p: string): boolean {
  const trimmed = p.replace(/[\\/]+$/, '')
  const last = trimmed.split(/[\\/]/).pop()
  return last === '.' || last === '..'
}

/**
 * 路径是 `/` 或其同义词（`//`、`///`、符号链接/junction 指向根目录）。
 * 根判定用 dev/ino 比较（GNU preserve-root 的精确语义）：字符串比较在
 * Windows 上会漏判（junction 指向 C:\ 时 realpath 是 "C:\\" 而非 "/"），
 * 而 dev/ino 在 Windows 与 POSIX 上都正确。空串不是根。
 *
 * Windows 语义说明：Node 的 `/` 解析为当前盘根（随 cwd 变化），而 Git
 * bash 的 `/` 是 MSYS 根——两者都只保护"字面 `/` 及其 dev/ino 等价物"，
 * 与 GNU rm 在 Git bash 的行为一致（GNU 同样不保护指向盘根的链接）。
 */
async function isRootPath(authored: string, p: string, deps: TrashCliDeps): Promise<boolean> {
  if (authored.length > 0 && authored.replace(/[\\/]+$/, '') === '') return true
  const st = await deps.stat(p)
  if (st === null) return false
  const root = await deps.stat('/')
  return root !== null && st.dev === root.dev && st.ino === root.ino
}

/** 探测目标名后缀（rename 探测临时名）。 */
const PROBE_SUFFIX = '.dsh-trash-probe'

/** 从 unknown 错误里取 errno 码（边界解析）。 */
function errnoCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const code = (err as Record<string, unknown>).code
  return typeof code === 'string' ? code : undefined
}

/** rename 探测：移到同目录临时名再改回；不改内容，返回 errno 码或 null（可移动）。 */
async function defaultProbeRename(from: string, to: string): Promise<string | null> {
  try {
    await fs.promises.rename(from, to)
  } catch (err) {
    return errnoCode(err) ?? 'UNKNOWN'
  }
  try {
    await fs.promises.rename(to, from)
    return null
  } catch {
    // 改名成功但改回失败（极罕见）：文件停在探测名下，按“无法移动”报告。
    return 'PROBE_STUCK'
  }
}

/**
 * rename 探测结果 → 可读原因（null = 无结论）。
 *
 * trash 的 windows-trash.exe 失败时把原因吞成 0x8000FFFF、stderr 为空，
 * 所以这里靠 rename 探测拿文件系统的真实回答；不同 errno 必须分开报，
 * 权限不足不是“被占用”。
 */
export function describeProbeCode(code: string | null): string | null {
  if (code === null) return null
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'no longer exists (removed by another process?)'
  if (code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'PROBE_STUCK') {
    return 'file is locked or cannot be moved by this process (close programs using it and retry)'
  }
  if (code === 'EPERM' || code === 'EACCES') return 'permission denied (read-only file or restricted directory)'
  return null
}

/**
 * 执行一次 rm 语义的回收站删除。
 *
 * 行为对齐 coreutils rm：
 * - 无 -r/-d 时目录报 `Is a directory` 并保留（rm4）；-d 遇到非空目录报 `Directory not empty`（d-2）；
 * - 不存在路径：-f 静默忽略（f-1），否则报 `No such file or directory`；
 * - `.`/`..` 结尾路径拒绝（r-4）；`/` 及同义词拒绝（r-root，preserve-root 默认开）；
 * - 符号链接按链接本身处理（lstat，dangling-symlink 移植）；
 * - trash 失败：-f 静默但退出 1，否则报 `cannot remove`；
 * - -v 输出 `removed 'x'` / `removed directory 'x'`（r-1/d-1/v-slash）；
 * - 退出码：全部成功 0，任一失败 1。
 */
export async function runTrashCli(argv: string[], deps: TrashCliDeps): Promise<void> {
  const parsed = parseRmArgs(argv)
  if (parsed.error !== undefined) {
    if (parsed.error.kind === 'missing-operand') {
      deps.stderr('rm: missing operand')
    } else if (parsed.error.kind === 'invalid-option') {
      deps.stderr(`rm: invalid option -- '${parsed.error.option}'`)
    } else if (parsed.error.kind === 'unrecognized-option') {
      deps.stderr(`rm: unrecognized option '${parsed.error.option}'`)
    } else if (parsed.error.kind === 'invalid-argument') {
      deps.stderr(`rm: invalid argument '${parsed.error.value}' for '${parsed.error.option}'`)
    } else {
      deps.stderr(`rm: option '${parsed.error.option}' doesn't allow an argument`)
    }
    deps.exit(1)
    return
  }

  const { recursive, force, verbose, dir, preserveRoot, paths } = parsed
  // Bash redefines `rm` with the authored argv verbatim, so `/d/code/foo` and
  // `/tmp/foo` reach the CLI unchanged. Node would read them as directories of
  // the current drive and silently target the wrong file, so fs/trash get the
  // native form. Checks on the wording and all messages keep what was typed:
  // resolving `/tmp/x/..` would hide the `..` that must be refused.
  const items: Array<{ authored: string; path: string; isDir: boolean }> = []
  let failed = false

  for (const authored of paths) {
    const p = fileSystemPath(authored)
    if (isDotOrDotDot(authored)) {
      deps.stderr(`rm: refusing to remove '.' or '..' directory: skipping '${authored}'`)
      failed = true
      continue
    }
    if (preserveRoot && (await isRootPath(authored, p, deps))) {
      deps.stderr("rm: it is dangerous to operate recursively on '/'")
      deps.stderr('rm: use --no-preserve-root to override this failsafe')
      failed = true
      continue
    }
    const st = await deps.lstat(p)
    if (st === null) {
      if (!force) {
        deps.stderr(`rm: cannot remove '${authored}': No such file or directory`)
        failed = true
      }
      continue
    }
    const refused = await refusal(authored, p, st, { recursive, dir }, deps)
    if (refused !== null) {
      if (!(force && refused.missing === true)) {
        deps.stderr(`rm: cannot remove '${authored}': ${refused.reason}`)
        failed = true
      }
      continue
    }
    items.push({ authored, path: p, isDir: st.isDirectory })
  }

  if (items.length > 0) {
    try {
      await recycle(items.map((item) => item.path), deps.trash)
    } catch (err) {
      // trash 的 windows-trash.exe 失败时 stderr 为空（实测退出码 0x8000FFFF），
      // 消息里只有命令行。win32 上用 rename 探测拿文件系统的真实回答，
      // 逐项区分“已被删掉（trash 部分成功）/被占用/权限不足”，其他平台维持原样。
      if (process.platform !== 'win32') {
        deps.stderr(`rm: cannot remove '${items[0].authored}': ${errorMessage(err)}`)
        failed = true
      } else {
        const probe = deps.probeRename ?? defaultProbeRename
        for (const item of items) {
          const code = await probe(item.path, `${item.path}${PROBE_SUFFIX}`)
          // trash 可能已把前几项移进回收站（exe 逐项处理、任一项失败即非零退出）。
          if (code === 'ENOENT' || code === 'ENOTDIR') continue
          deps.stderr(`rm: cannot remove '${item.authored}': ${describeProbeCode(code) ?? errorMessage(err)}`)
          failed = true
        }
      }
    }
  }

  if (verbose && !failed) {
    for (const { authored, isDir } of items) {
      deps.stdout(isDir ? `removed directory '${normalizeTrailingSlash(authored)}'` : `removed '${authored}'`)
    }
  }

  deps.exit(failed ? 1 : 0)
}
