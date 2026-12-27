/**
 * rmSafe: 在会话 shell 里把 `rm` 重定义成函数，参数原样转交 trash-cli，删除的
 * 文件进系统回收站。定义随会话快照加载，与初始化脚本、命令覆盖走同一条路，
 * 所以开关一变就换一份快照，不会残留。
 *
 * 逃生口：`command rm` 或绝对路径（/usr/bin/rm）走真删除。`\rm` 只抑制 alias
 * 展开、不抑制函数查找，不是逃生口。
 * @module @xiaoso/dsh-tool-plus/bash/rm-safe
 */
import { fileURLToPath } from 'node:url'
import { resolveWindowsTempDir } from '../shared/windows-tmp-path.ts'
import { quoteShellArg } from './shell-quote.ts'

/** trash-cli 构建产物路径（lib/trash-cli.mjs，与主 bundle 同目录）。 */
export function rmSafeCliPath(): string {
  return fileURLToPath(new URL('./trash-cli.mjs', import.meta.url))
}

/** 设了 `NODE_USE_ENV_PROXY` 的机器上，Node 每次启动都警告代理还是实验功能，会混进 `rm` 的输出。只关这一种。 */
const NO_PROXY_WARNING = '--disable-warning=UNDICI-EHPA'

/**
 * `rm` 的 shell 函数定义。
 *
 * Windows 上一并固定 TMP：shell 的 `/tmp` 按宿主进程的临时目录算，会话里改了 TMP
 * 也不变，子进程得用同一个目录，否则会去删别处的同名文件。
 *
 * 写 `function rm {`，不写 `rm() {`：用户有同名别名时后一种解析不了，`rm` 就成了永久删除。
 */
export function rmSafeFunction(nodePath: string = process.execPath, cliPath: string = rmSafeCliPath()): string {
  const temp = process.platform === 'win32' ? `TMP=${quoteShellArg(resolveWindowsTempDir())} ` : ''
  return `function rm { ${temp}${quoteShellArg(nodePath)} ${NO_PROXY_WARNING} ${quoteShellArg(cliPath)} "$@"; }`
}
