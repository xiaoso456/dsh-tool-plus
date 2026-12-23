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
import { quoteShellArg } from './shell-quote.ts'

/** trash-cli 构建产物路径（lib/trash-cli.mjs，与主 bundle 同目录）。 */
export function rmSafeCliPath(): string {
  return fileURLToPath(new URL('./trash-cli.mjs', import.meta.url))
}

/** `rm` 的 shell 函数定义。 */
export function rmSafeFunction(nodePath: string = process.execPath, cliPath: string = rmSafeCliPath()): string {
  return `rm() { ${quoteShellArg(nodePath)} ${quoteShellArg(cliPath)} "$@"; }`
}
