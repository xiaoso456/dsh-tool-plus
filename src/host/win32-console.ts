/**
 * Windows：给宿主进程补一个**不可见**控制台，让它的 console 子进程去继承。
 *
 * 宿主是 GUI 子系统镜像（`DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1`），
 * Windows 从不给它分配控制台；父进程没有控制台时子进程会**新建**一个，而默认
 * 终端是 Windows Terminal → 每条命令闪一个窗口。宿主拥有一个不可见控制台之后
 * （Windows 11 24H2+ 无窗口分配，旧系统附加到无窗口控制台），子进程只是继承它，
 * 不再新建。
 *
 * Win32 原生侧已与 `@oh-my-pi/pi-natives` 解耦，改为按需加载独立可选的
 * `@xiaoso/win32-hidden-console` 包；未安装或调用失败时静默降级，不影响插件运行。
 *
 * 三条硬约束（都有测试钉住）：只在 win32 生效、addon 没有该导出或调用抛错时只降级
 * 不抛、未知返回值按不可用处理。
 * @module @xiaoso/dsh-tool-plus/host/win32-console
 */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { HiddenConsoleStatusValue } from '../rpc/runtime-status.ts'

const PACKAGE = '@xiaoso/win32-hidden-console'

/** 一次安装的结果；调用方用来记日志，并交给设置页的状态检测。 */
export type HiddenConsoleOutcome =
  | 'not-windows'
  | 'native-unavailable'
  | 'console-present'
  | 'alloc-failed'
  | 'allocated'

/** 原生侧会返回的三种结果；其余（含空串）都按不可用处理。 */
const NATIVE_OUTCOMES = ['console-present', 'alloc-failed', 'allocated'] as const
type NativeOutcome = (typeof NATIVE_OUTCOMES)[number]

function isNativeOutcome(value: string): value is NativeOutcome {
  return (NATIVE_OUTCOMES as readonly string[]).includes(value)
}

/** 独立可选包 `@xiaoso/win32-hidden-console` 的唯一导出。 */
interface HostConsoleNative {
  hideHostConsole?: () => string
}

/**
 * 安装隐藏控制台（幂等）。宿主已有控制台时原生侧返回 `console-present` 且零副作用。
 * @param platform - 当前平台（注入以便测试非 win32 分支）。
 * @param call - 调原生导出；addon 没有这个符号（回落到上游 addon）时传 undefined。
 * @returns 本次安装的结果。
 */
export function installHiddenHostConsole(
  platform: NodeJS.Platform,
  call: (() => string) | undefined,
): HiddenConsoleOutcome {
  if (platform !== 'win32') return 'not-windows'
  if (call === undefined) return 'native-unavailable'
  let outcome: string
  try {
    outcome = call()
  } catch {
    // napi 会把 Rust panic 转成 JS 异常，ABI 不符也在这里冒出来：一样只降级。
    return 'native-unavailable'
  }
  if (isNativeOutcome(outcome)) return outcome
  // JS 侧比 addon 新（拿到的是别的字符串）：当没有这个能力处理，别把未知状态当成功。
  return 'native-unavailable'
}

/**
 * 尝试加载独立可选的 win32 隐藏控制台原生包；未安装时返回 undefined 并静默降级。
 * `requireModule` 注入供单测在模块边界断言，生产路径走当前模块的 createRequire。
 */
export function loadHostConsoleCall(
  requireModule: (id: string) => unknown = createRequire(import.meta.url),
): (() => string) | undefined {
  try {
    const bindings = requireModule(PACKAGE) as HostConsoleNative | undefined
    const fn = bindings?.hideHostConsole
    return typeof fn === 'function' ? () => fn() : undefined
  } catch {
    return undefined
  }
}

/**
 * 插件入口调用：win32 且 addon 带该导出时才安装。
 * @returns 本次安装的结果。
 */
export function ensureInheritableHiddenConsole(): HiddenConsoleOutcome {
  return installHiddenHostConsole(process.platform, loadHostConsoleCall())
}

/** 磁盘上现在装着的版本；没装时为 null。每次重读，插件启动后才装上或删掉的也看得见。 */
export function installedConsoleVersion(): string | null {
  try {
    const manifest = createRequire(import.meta.url).resolve(`${PACKAGE}/package.json`)
    return (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version ?? null
  } catch {
    return null
  }
}

/**
 * 设置页显示的状态。只看启动时的结果和磁盘上的包，不重新安装控制台：检测不该有副作用。
 * @param outcome - 插件启动时那次安装的结果。
 * @param version - 磁盘上现在装着的版本，没装时为 null。
 */
export function hiddenConsoleStatus(outcome: HiddenConsoleOutcome, version: string | null): HiddenConsoleStatusValue {
  if (outcome === 'not-windows') return { status: 'not-needed' }
  if (version === null) return { status: 'failed', reason: 'package-missing' }
  if (outcome === 'native-unavailable') return { status: 'failed', reason: 'not-loaded' }
  if (outcome === 'alloc-failed') return { status: 'failed', reason: 'alloc-failed' }
  return { status: 'active', version }
}
