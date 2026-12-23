/**
 * 动作判定：四个面板动作各自"能不能做、要不要做、做了变成什么"。**纯函数**。
 *
 * 这一层存在的理由：真正落盘的是宿主自己的 `ctx.configEditor.edit()`，它**每次
 * 调用都会重写 profile 补丁文件**（哪怕内容一个字没变）。所以"是否值得写"必须
 * 在调用它**之前**判定，否则面板每点一次都会白改一次 mtime、白触发一轮 HMR 重载。
 *
 * - `upgrade`（最小更新）：只把仍挂着的官方冲突行翻成 `disabled: true`；
 * - `align`（对齐模板）：把生效的 plugins 整份换成所选模板声明的 plugins；
 * - `rebase`（跟随官方）：换成当前环境官方声明套上我们增量的结果；
 * - `revert`（恢复随包）：让宿主删掉 profile 补丁里那一行的 `config`，回落到随包声明。
 *   *对齐到自己的随包声明* 就是撤销覆盖，直接归约到它。
 * @module @xiaoso/dsh-tool-plus/presets/plan
 */

import type { PresetActionValue } from '../rpc/presets.ts'
import { disableConflicts, mountedConflicts } from './conflicts.ts'
import type { RebaseResult } from './rebase.ts'
import { isRowList, sameValue, type PresetRow } from './rows.ts'

/** 判定所需的全部事实。`plugins` 类的值来自宿主配置，形状未知。 */
export interface PresetPlanInput {
  action: PresetActionValue
  /** 这个 preset 是不是本插件声明的；别人的 preset 只修冲突行。 */
  ours: boolean
  /** 用户是否在 profile 层写过覆盖。 */
  customized: boolean
  /** 生效的 plugins。 */
  plugins: unknown
  /** 随包声明的 plugins。 */
  bundled: unknown
  /** `align` 的目标模板 plugins。 */
  template?: unknown
  /** `rebase` 的派生结果。 */
  official?: RebaseResult
}

/** 判定结果。 */
export type PresetPlan =
  /** 已经是想要的样子，不要写。 */
  | { kind: 'noop' }
  /** 做不了，原因给用户看。 */
  | { kind: 'refused'; reason: string }
  | { kind: 'revert' }
  /** `rewrite` 作用在写入时重新读到的 plugins 上，所以不会盖掉判定之后发生的改动。 */
  | { kind: 'rewrite'; rewrite: (current: unknown) => unknown; changes: string[] }

const NOOP: PresetPlan = { kind: 'noop' }

function refused(reason: string): PresetPlan {
  return { kind: 'refused', reason }
}

/** 整份换成 `next`；已经相同就不写。 */
function replaceWith(next: PresetRow[], current: unknown): PresetPlan {
  return sameValue(next, current) ? NOOP : { kind: 'rewrite', rewrite: () => next, changes: [] }
}

export function planPresetAction(input: PresetPlanInput): PresetPlan {
  const { action, ours, customized, plugins, bundled, template, official } = input

  if (action === 'upgrade') {
    if (!isRowList(plugins)) return refused('the plugin list of this preset is not a readable row list')
    const changes = mountedConflicts(plugins)
    if (changes.length === 0) return NOOP
    return { kind: 'rewrite', rewrite: current => (isRowList(current) ? disableConflicts(current).plugins : current), changes }
  }

  if (!ours) return refused('only presets this plugin declares can be rewritten as a whole')

  if (action === 'revert') return customized ? { kind: 'revert' } : NOOP

  if (action === 'align') {
    if (!isRowList(template)) return refused('the chosen template has no readable plugin list')
    if (sameValue(template, bundled)) return customized ? { kind: 'revert' } : NOOP
    return replaceWith(template, plugins)
  }

  if (official === undefined) return refused('there is no official preset to follow')
  return official.ok ? replaceWith(official.plugins, plugins) : refused(official.reason)
}
