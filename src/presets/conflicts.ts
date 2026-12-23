/**
 * 冲突不变式：一个 preset「接上了本插件的工具」当且仅当官方那 4 个工具行
 * 处于**不存在**或 **`disabled: true`** 状态。
 *
 * 原因（这套设计的地基，别丢）：`@xiaoso/dsh-tool-plus` 作为包在**宿主面**
 * 加载时，它自己的 profile 补丁已经禁用了这 4 行并插入**一行全局** `tool-plus`；
 * 注册表按 scope 分层、就近优先，所以宿主面那一份已经服务所有会话。若某个
 * preset 又在 **agent 面**挂一份同名工具行，就会用**第二个 `apply()` 影子实例**
 * 盖掉健康的宿主实例，而那个实例的 settings 注入永不触发（cfg 退化成
 * replace-mode 读取 —— 2026-08-25 hashline 事故的根因）。
 *
 * `disabled` 严格等于布尔 `true` 才算已处理：缺席、`false`、字符串、`!!js` 表达式
 * 统统算冲突（`!!js` 在挂载时才求值，我们要的是无条件关闭）。
 * @module @xiaoso/dsh-tool-plus/presets/conflicts
 */

import { rowId, type PresetRow } from './rows.ts'

/** 官方 standard / ptc / cordis 会挂的 4 个工具行 id，也是面板报告它们的顺序。 */
const PRESET_CONFLICT_IDS: readonly string[] = ['tool-bash', 'tool-pwsh', 'tool-fs', 'tool-fs-search']

/** 仍挂着的冲突行 id（只看顶层行）。 */
export function mountedConflicts(plugins: readonly PresetRow[]): string[] {
  return PRESET_CONFLICT_IDS.filter(id => plugins.some(row => rowId(row) === id && row.disabled !== true))
}

/**
 * 把仍挂着的冲突行翻成 `disabled: true`（不改别的行、不删行、不碰 group 内的行）。
 * @returns 新列表与被关掉的行 id；`disabled` 为空表示没有冲突。
 */
export function disableConflicts(plugins: readonly PresetRow[]): { plugins: PresetRow[]; disabled: string[] } {
  const disabled = mountedConflicts(plugins)
  return {
    plugins: plugins.map(row => (disabled.includes(rowId(row) ?? '') ? { ...row, disabled: true } : row)),
    disabled,
  }
}
