/**
 * 更新会改哪些地方：逐项列出一份 plugins 现在的值和更新后的值。
 *
 * 比**展开到叶子的点号路径**（`config.thresholdRatio`、`config.models[0].id`）：真实漂移
 * 常藏在嵌套键里，只比顶层键会得出"没有差异"的错误结论。行序不同不算差异。
 * @module @xiaoso/dsh-tool-plus/presets/changes
 */

import type { PresetChangeValue } from '../rpc/presets.ts'
import { flattenRows, rowLeaves, type PresetRow } from './rows.ts'

/** 现在的行序在前，更新后才有的行补在后。整行增减时 `path` 为空，也没有值。 */
export function changesBetween(now: readonly PresetRow[], next: readonly PresetRow[]): PresetChangeValue[] {
  const before = flattenRows(now)
  const after = flattenRows(next)
  const changes: PresetChangeValue[] = []
  for (const [row, content] of before) {
    const counterpart = after.get(row)
    if (counterpart === undefined) {
      changes.push({ kind: 'removed', row, path: '' })
      continue
    }
    const a = rowLeaves(content)
    const b = rowLeaves(counterpart)
    for (const [path, value] of a) {
      const other = b.get(path)
      if (other === undefined) changes.push({ kind: 'removed', row, path, now: value })
      else if (other !== value) changes.push({ kind: 'changed', row, path, now: value, next: other })
    }
    for (const [path, value] of b) if (!a.has(path)) changes.push({ kind: 'added', row, path, next: value })
  }
  for (const row of after.keys()) if (!before.has(row)) changes.push({ kind: 'added', row, path: '' })
  return changes
}
