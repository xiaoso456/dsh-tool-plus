/**
 * 预设面板的纯映射层：把 `presets/status` / `presets/apply` / `presets/compare`
 * 的返回值翻成本地化文案、可用动作与差异摘要。零 React、零 DOM、零 I/O ——
 * 由 `tests/unit/preset-panel.spec.ts` 单独覆盖，UI（`PresetPanel.tsx`）只做渲染。
 *
 * 语义基线（dsh 0.1.7 起，别再按旧目录机制理解）：
 * - 预设是 profile 配置里的一条 `@deepseek-ai/dsh-agent-preset` 声明行；
 * - "没被改动过" = 这一行在 profile 补丁里**没有** `config`（`customized === false`）；
 * - 四个动作：`rebase` 按当前官方声明重新派生、`upgrade` 只禁冲突行、
 *   `align` 用所选模板整份替换 plugins、`revert` 删掉覆盖回落到随包声明；
 * - 本插件只**声明**两个预设（{@link BUNDLED_PRESET_IDS}）；别的 preset 归别人，
 *   面板最多替它修冲突行，不改它的内容。
 *
 * 类型与端点名直接取自共享契约模块 `src/rpc/presets.ts`
 * （两半同一个来源，客户端这一侧不复制一份会漂移的定义）。
 * @module @xiaoso/dsh-tool-plus/client/preset-panel
 */

import { OFFICIAL_BASE_OF } from '../presets/rebase.ts'
import {
  BUNDLED_PRESET_IDS,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetCompareValue,
  type PresetStatusValue,
  type PresetTemplateValue,
} from '../rpc/presets.ts'
import type { BashPlusLocaleKey } from './locales.ts'

/**
 * 官方工具行 id → 面向使用者的名字。id 是内部标识，不直接出现在界面上；
 * 表外的 id（将来上游换名）退回原样显示，宁可难看也不吞掉信息。
 */
const CONFLICT_NAME_KEYS: Record<string, BashPlusLocaleKey> = {
  'tool-bash': 'presetEntryCommand',
  'tool-pwsh': 'presetEntryPwsh',
  'tool-fs': 'presetEntryFiles',
  'tool-fs-search': 'presetEntrySearch',
}

/**
 * 选中的预设：手动选过且仍在场就用它（重拉状态后它可能已经消失），否则选随包的
 * 第一份，再退清单第一项。
 */
export function resolveSelectedPresetId(
  presets: readonly PresetStatusValue[],
  current: string | undefined,
): string | undefined {
  return firstPresent(presets, [current, ...BUNDLED_PRESET_IDS])
}

/** 按优先级取第一个仍在清单里的 id；都不在就退清单第一项，空清单返回 undefined。 */
function firstPresent(items: readonly { id: string }[], preferred: readonly (string | undefined)[]): string | undefined {
  return preferred.find(id => items.some(item => item.id === id)) ?? items[0]?.id
}

/** 下拉选项文案：优先展示声明里的显示名，缺了就退 id。 */
export function presetLabel({ id, name }: { id: string; name?: string }): string {
  return name || id
}

/**
 * 状态点色调：绿 = 正常（不用管），黄 = 有需要处理的东西，红 = 读不到/无法比较。
 * 宿主有 `--dsw-alias-state-{success,warn,error}-primary` 三档 token，直接用。
 */
export type PresetTone = 'ok' | 'warn' | 'error'

/** 一个状态点：色调 + 一句话。 */
export interface PresetIndicator {
  tone: PresetTone
  label: string
}

/**
 * 状态点 ①（工具行）：这份预设里我们那几个官方工具行是否都已禁用 ——
 * 也就是"本插件的工具在这个预设里是否生效"。
 * @param t - 文案表。
 * @param compare - 当前比较结果；尚未返回时给"正在检查"的黄点。
 * @returns 状态点。
 */
export function presetToolIndicator(
  t: (key: BashPlusLocaleKey) => string,
  compare: PresetCompareValue | null,
): PresetIndicator {
  if (compare === null) return { tone: 'warn', label: t('presetToolLoading') }
  if (compare.status === 'unreadable') return { tone: 'error', label: t('presetToolError') }
  if (compare.conflicts.length > 0) {
    return {
      tone: 'warn',
      label: t('presetToolWarn').replace('{count}', String(compare.conflicts.length)),
    }
  }
  return { tone: 'ok', label: t('presetToolOk') }
}

/**
 * 状态点 ②（完整比较）：这份预设的内容与我们选中的模板差多少 ——
 * 不只是工具开关，整份插件行列表都算。
 * @param t - 文案表。
 * @param compare - 当前比较结果；尚未返回时给"正在比较"的黄点。
 * @returns 状态点。
 */
export function presetCompareIndicator(
  t: (key: BashPlusLocaleKey) => string,
  compare: PresetCompareValue | null,
): PresetIndicator {
  if (compare === null) return { tone: 'warn', label: t('presetCompareLoading') }
  if (compare.status === 'unreadable') return { tone: 'error', label: t('presetCompareError') }
  if (compare.items.length === 0) return { tone: 'ok', label: t('presetCompareOk') }
  return {
    tone: 'warn',
    label: t('presetCompareWarn').replace('{count}', String(compare.items.length)),
  }
}

/** 差异弹窗的一行：路径 + 两侧的值（缺失/整行用本地化占位）。 */
export interface PresetDiffRow {
  path: string
  /** 这份预设的值。 */
  yours: string
  /** 模板的值。 */
  template: string
}

/**
 * 差异弹窗的行：把比较结果翻成"路径 / 两份各自的值"三列。
 * 值缺失或整行差异都给出占位词，让用户一眼看出哪边没有。
 * @param t - 文案表。
 * @param compare - 当前比较结果。
 * @returns 表格行；不可比较时为空数组。
 */
export function presetDiffRows(
  t: (key: BashPlusLocaleKey) => string,
  compare: PresetCompareValue | null,
): PresetDiffRow[] {
  if (compare === null || compare.status === 'unreadable') return []
  const absent = t('presetDiffAbsent')
  const whole = t('presetDiffWholeRow')
  return compare.items.map((item) => {
    const path = item.path === '' ? item.row : `${item.row}.${item.path}`
    switch (item.kind) {
      case 'changed':
        return { path, yours: item.yours ?? '', template: item.template ?? '' }
      case 'only-yours':
        return { path, yours: item.yours ?? '', template: absent }
      case 'only-template':
        return { path, yours: absent, template: item.template ?? absent }
      case 'row-only-yours':
        return { path, yours: whole, template: absent }
      case 'row-only-template':
        return { path, yours: absent, template: whole }
    }
  })
}

/**
 * 选中的模板：①手动选过且仍在场就用它；②否则选与当前预设**同名**的那份
 * （`tool-plus-ptc` 就该比 `tool-plus-ptc`）；③再退随包的第一份
 * （`BUNDLED_PRESET_IDS[0]`，即 `tool-plus-standard`，别按目录名排序撞上 ptc）；
 * ④最后退清单第一项。清单为空返回 undefined。
 * @param templates - 可选模板清单。
 * @param current - 当前选中的模板 id。
 * @param presetId - 当前选中的预设 id（同名模板优先）。
 * @returns 选中的模板 id。
 */
export function resolveSelectedTemplateId(
  templates: readonly PresetTemplateValue[],
  current: string | undefined,
  presetId: string | undefined,
): string | undefined {
  return firstPresent(templates, [current, presetId, ...BUNDLED_PRESET_IDS])
}

/**
 * 补充说明行：为什么读不到、这个 preset 归谁、以及"你改过它"这件事。
 * 差异不在这里铺开 —— 它进了「查看差异」弹窗，正文只留状态点与必要解释。
 * @param t - 文案表。
 * @param status - 该预设的状态。
 * @param writable - 本部署有没有可编辑的 profile。
 * @returns 要渲染的说明行（可能为空）。
 */
export function presetNotes(
  t: (key: BashPlusLocaleKey) => string,
  status: PresetStatusValue,
  writable = true,
): string[] {
  const notes: string[] = []
  if (!writable) notes.push(t('presetNoteNoProfile'))
  if (status.broken !== undefined) {
    notes.push(t('presetNoteBroken').replace('{reason}', status.broken))
  } else if (status.unrecognized) {
    notes.push(t('presetNoteUnrecognized'))
  }
  if (status.source === 'ours' && writable && status.entryId === undefined) {
    notes.push(t('presetNoteNoRow'))
  }
  if (status.source === 'other') notes.push(t('presetNoteOther'))
  else if (status.customized) notes.push(t('presetNoteCustomized'))
  return notes
}

/**
 * 该预设可执行的动作，按渲染顺序。
 *
 * - 本部署没有可编辑 profile（`writable === false`）→ 一个动作都不给；
 * - 这一行不可寻址（`entryId` 缺席）→ 一个动作都不给（写了也没地方落）；
 * - **别人的** preset → 只给 `upgrade`（我们只该修冲突行，不该替别人重写内容）；
 * - **我们的** preset → `upgrade` + `align`；有覆盖时再加 `revert`；
 * - 内容不可识别时 `upgrade` 没有意义（它要逐行判定），只给 `align` / `revert`。
 * @param status - 该预设的状态。
 * @param writable - 本部署有没有可编辑的 profile。
 * @returns 动作清单。
 */
export function presetActions(status: PresetStatusValue, writable = true): PresetActionValue[] {
  if (!writable || status.entryId === undefined) return []
  if (status.source === 'other') return status.unrecognized ? [] : ['upgrade']
  if (status.unrecognized) return status.customized ? ['rebase', 'align', 'revert'] : ['rebase', 'align']
  return status.customized ? ['rebase', 'upgrade', 'align', 'revert'] : ['rebase', 'upgrade', 'align']
}

/** 动作按钮文案。 */
export function presetActionText(
  t: (key: BashPlusLocaleKey) => string,
  action: PresetActionValue,
): string {
  if (action === 'rebase') return t('presetActionRebase')
  if (action === 'align') return t('presetActionAlign')
  if (action === 'revert') return t('presetActionRevert')
  return t('presetActionUpdate')
}

/** 我们的预设跟随的官方预设名（如 tool-plus-standard → standard），供文案点名。 */
function officialLabelOf(presetId: string): string {
  return OFFICIAL_BASE_OF[presetId] ?? presetId
}

/** 需要二次确认的动作：会动到用户已有内容的动作（跟随官方会整份重派生，同样需要确认）。 */
export function presetActionNeedsConfirm(action: PresetActionValue): boolean {
  return action === 'rebase' || action === 'align' || action === 'revert'
}

/**
 * 动作按钮的悬浮说明：讲清这个按钮**具体会做什么**，以及当前状态下有没有意义。
 * 用户要求"一眼看出含义"：需要更新时说清改哪几行，不需要更新时也要明说无需更新。
 * @param t - 文案表。
 * @param action - 该按钮的动作。
 * @param status - 该预设状态（决定"要不要更新"）。
 * @param templateLabel - 当前所选模板的显示名（对齐提示里点名它是哪份）。
 * @returns 悬浮提示文案。
 */
export function presetActionHint(
  t: (key: BashPlusLocaleKey) => string,
  action: PresetActionValue,
  status: PresetStatusValue,
  templateLabel: string,
): string {
  const fill = (key: BashPlusLocaleKey, values: Record<string, string>): string => {
    let text = t(key)
    for (const [name, value] of Object.entries(values)) text = text.replaceAll(`{${name}}`, value)
    return text
  }
  if (action === 'rebase') return fill('presetActionRebaseHint', { official: officialLabelOf(status.id) })
  if (action === 'align') return fill('presetActionAlignHint', { template: templateLabel })
  if (action === 'revert') return t('presetActionRevertHint')
  if (status.conflicts.length === 0) return t('presetActionUpdateNothing')
  return fill('presetActionUpdateHint', {
    count: String(status.conflicts.length),
    rows: presetConflictNames(t, status.conflicts).join(t('presetListSeparator')),
  })
}

/** 冲突行 id → 面向使用者的名字列表（保序、不去重）。 */
export function presetConflictNames(t: (key: BashPlusLocaleKey) => string, conflicts: readonly string[]): string[] {
  return conflicts.map(id => {
    const key = CONFLICT_NAME_KEYS[id]
    return key === undefined ? id : t(key)
  })
}

/**
 * 二次确认文案。两个动作都会动到用户可能已经改过的内容，所以必须说清后果，
 * 并且**点名写入位置**——这是本插件唯一会改用户 profile 配置的地方。
 * @param t - 文案表。
 * @param status - 该预设状态。
 * @param action - 待确认的动作。
 * @param templateLabel - 所选模板的显示名。
 * @returns 确认文案。
 */
export function presetConfirmText(
  t: (key: BashPlusLocaleKey) => string,
  status: PresetStatusValue,
  action: PresetActionValue,
  templateLabel: string,
): string {
  if (action === 'revert') return t('presetConfirmRevert')
  if (action === 'rebase') return t('presetConfirmRebase').replace('{official}', officialLabelOf(status.id))
  const lines = [t('presetConfirmAlign').replace('{template}', templateLabel)]
  if (status.customized) lines.push(t('presetConfirmAlignEdits'))
  return lines.join('\n')
}

/**
 * 执行前摘要：**当前状态**下有什么需要处理的。没事可做时返回 null
 * （不渲染这一行）——用户明确要求去掉"工具行都已禁用，无需调整。"这种没有
 * 信息量的状态句。
 * @param t - 文案表。
 * @param status - 该预设状态。
 * @returns 摘要文案，或 null（无需渲染）。
 */
export function presetPendingText(t: (key: BashPlusLocaleKey) => string, status: PresetStatusValue): string | null {
  if (status.source === 'ours' && status.entryId === undefined) return null
  if (status.unrecognized) return t('presetPendingBroken')
  if (status.conflicts.length === 0) return null
  const names = presetConflictNames(t, status.conflicts)
  return t('presetPendingRows')
    .replace('{count}', String(status.conflicts.length))
    .replace('{rows}', names.join(t('presetListSeparator')))
}

/**
 * 执行后结果：成功（改了几处、改了哪几处）/ 无变化 / 失败原因。
 * 多行文本，`\n` 分段；调用方的结果行按 `white-space: pre-wrap` 渲染。
 *
 * `action` 必须传：宿主只在 `upgrade` 时返回逐行改动（`align` 是整份替换、
 * `revert` 是删覆盖，两者的 `changes` 恒为空），所以它们不能套用"调整了 N 行"
 * 的句式 —— 否则会渲染成"调整了 0 处"这种假话。
 * @param t - 文案表。
 * @param result - 宿主返回的执行结果。
 * @param action - 刚执行的动作。
 * @returns 结果文案。
 */
export function presetResultText(
  t: (key: BashPlusLocaleKey) => string,
  result: PresetActionResultValue,
  action: PresetActionValue,
): string {
  if (!result.ok) {
    return t('presetResultFailed').replace('{reason}', result.reason ?? t('presetFailUnknown'))
  }
  const lines: string[] = []
  if (action === 'rebase') {
    lines.push(result.changed ? t('presetResultRebaseDone') : t('presetResultRebaseNoChange'))
  } else if (action === 'align') {
    lines.push(result.changed ? t('presetResultAlignDone') : t('presetResultAlignNoChange'))
  } else if (action === 'revert') {
    lines.push(result.changed ? t('presetResultRevertDone') : t('presetResultRevertNoChange'))
  } else if (!result.changed) {
    lines.push(t('presetResultNoChange'))
  } else {
    lines.push(t('presetResultDone').replace('{count}', String(result.changes.length)))
    if (result.changes.length > 0) {
      const names = presetConflictNames(t, result.changes)
      lines.push(t('presetResultRows').replace('{rows}', names.join(t('presetListSeparator'))))
    }
  }
  // 只有真写盘时宿主才会落备份，所以这一行出现即代表"改动前的内容留了一份"。
  if (result.backupPath !== undefined) lines.push(t('presetResultBackup'))
  return lines.join('\n')
}
