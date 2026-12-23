/**
 * 预设比较：把"某份 preset 生效的 plugins"和"某个随包声明的 plugins"放在一起看。
 *
 * 面板是两块信息、两个状态点：
 *   ①**工具行**：这份 preset 里那 4 个冲突行都禁用了吗（=`conflicts`）；
 *   ②**完整比较**：内容上和选中的模板差多少（=`items`，弹窗里逐条展示）。
 *
 * 比**展开到叶子的点号路径**（`config.thresholdRatio`、`config.models[0].id`）：真实漂移
 * 常藏在嵌套键里，只比顶层键会得出"没有差异"的错误结论。冲突行的 `disabled` 也照报，
 * 否则会出现"内容一致、工具行却没配好"这种自相矛盾的读数。行序不同不算差异。
 * @module @xiaoso/dsh-tool-plus/presets/compare
 */

import type { PresetCompareValue, PresetDeltaItemValue } from '../rpc/presets.ts'
import { mountedConflicts } from './conflicts.ts'
import { flattenRows, isRowList, rowLeaves, type PresetRow } from './rows.ts'

/** 一次比较的结果，不含"比的是谁和谁"。 */
export type PresetComparison = Omit<PresetCompareValue, 'presetId' | 'templateId'>

/** 逐条列出差异：你这份的行序在前，对方独有的行补在后。 */
function differences(yours: readonly PresetRow[], template: readonly PresetRow[]): PresetDeltaItemValue[] {
  const mine = flattenRows(yours)
  const theirs = flattenRows(template)
  const items: PresetDeltaItemValue[] = []
  for (const [row, content] of mine) {
    const counterpart = theirs.get(row)
    if (counterpart === undefined) {
      items.push({ kind: 'row-only-yours', row, path: '' })
      continue
    }
    const a = rowLeaves(content)
    const b = rowLeaves(counterpart)
    for (const [path, value] of a) {
      const other = b.get(path)
      if (other === undefined) items.push({ kind: 'only-yours', row, path, yours: value })
      else if (other !== value) items.push({ kind: 'changed', row, path, yours: value, template: other })
    }
    for (const [path, value] of b) if (!a.has(path)) items.push({ kind: 'only-template', row, path, template: value })
  }
  for (const row of theirs.keys()) if (!mine.has(row)) items.push({ kind: 'row-only-template', row, path: '' })
  return items
}

/** 比较两份 `config.plugins`（形状未知）；任一侧不是合法行列表时是 `unreadable`，绝不猜。 */
export function comparePlugins(yours: unknown, template: unknown): PresetComparison {
  if (!isRowList(yours) || !isRowList(template)) return { status: 'unreadable', conflicts: [], items: [] }
  return { status: 'ok', conflicts: mountedConflicts(yours), items: differences(yours, template) }
}
