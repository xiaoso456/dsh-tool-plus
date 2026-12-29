/**
 * Tool-plus configuration single source of truth: every settable field across
 * all ported tools (bash + read + write/edit guard), its kind, default value,
 * UI copy keys, and its group/tool membership — plus the tool-tab map the
 * settings page renders.
 *
 * This module is intentionally dependency-free (no host services): the Host
 * schema and resolved config (`src/config/settings.ts`) and the browser settings
 * UI (`src/client/*`) are derived from it. The only import is the locale key type, which is
 * type-only and erased at build time.
 * @module @xiaoso/dsh-tool-plus/config
 */

import type { BashPlusLocaleKey } from '../client/locales.ts'

/** A value a settings field can hold (mirrors the schema types). `order` and `tools` fields hold a list. */
export type ToolPlusFieldValue = number | boolean | string | readonly string[]

/**
 * Field control kinds the settings UI renders.
 *
 * `order` holds the chosen options in the user's order; an option that is
 * switched off is absent. `text` holds free text, edited in a dialog; empty
 * stands for the default text. `model` holds `provider/model`, or an empty string for
 * the session's own model; its choices come from the host. `tools` holds what is
 * switched off out of a list that comes from the host as well.
 */
export type ToolPlusFieldKind = 'number' | 'boolean' | 'select' | 'order' | 'model' | 'text' | 'tools' | 'action'

/** One selectable option of a `select` field. */
export interface ToolPlusSelectOption {
  value: string
  labelKey: BashPlusLocaleKey
  /** What the option does, where the control has room for it (`order`). */
  hintKey?: BashPlusLocaleKey
  /** How the option does on each point of the field's {@link ToolPlusField.comparison}, in that order. */
  traits?: readonly BashPlusLocaleKey[]
}

/** The options of an `order` field side by side, shown behind its info icon. */
export interface ToolPlusComparison {
  /** Column headings; every option has one trait for each. */
  points: readonly BashPlusLocaleKey[]
  /** Where the figures come from. */
  noteKey: BashPlusLocaleKey
}

/** One part of the explanation behind an info icon: a text, or pairs of a case and what goes with it. */
export interface ToolPlusAbout {
  titleKey: BashPlusLocaleKey
  textKey?: BashPlusLocaleKey
  rows?: readonly (readonly [caseKey: BashPlusLocaleKey, meaningKey: BashPlusLocaleKey])[]
}

/** Conditional visibility: show this field only while a condition field matches. */
export interface ToolPlusFieldVisibility {
  /** Show only while this boolean field is true (a master switch). */
  requiresEnabled?: string
  /** Show only while this boolean field is false (a switch that makes the rest pointless). */
  requiresDisabled?: string
  /** Show only while this select field equals the value, or one of them. */
  requiresSelect?: { field: string; value: string | readonly string[] }
  /** Show only while this `order` field has the option switched on. */
  requiresOption?: { field: string; value: string }
  /** Hide while this select field equals the value (e.g. hide head bytes in tail mode). */
  hideWhenSelect?: { field: string; value: string }
}

/** One configurable field of the plugin's tools. */
export interface ToolPlusField {
  /** Settings namespace key (flat schema key). */
  name: string
  /** Control kind the UI renders. */
  kind: ToolPlusFieldKind
  /** Schema default; a cleared user field reverts to this value. */
  default: ToolPlusFieldValue
  /** Locale keys for the control label and hint. */
  labelKey: BashPlusLocaleKey
  hintKey?: BashPlusLocaleKey
  /** Optional hover/focus explanation rendered behind an info icon. */
  tipKey?: BashPlusLocaleKey
  /** An explanation too long for one text, in place of `tipKey`. */
  about?: readonly ToolPlusAbout[]
  /** `number` fields: only whole numbers from the first to the second make sense. */
  wholeBetween?: readonly [min: number, max: number]
  /** `order` fields: a table of the options in place of the text behind the info icon. */
  comparison?: ToolPlusComparison
  /** Group id (a Bash subgroup or the whole-tool group); order = render order. */
  group: string
  /** Owning tool tab. */
  tool: ToolPlusToolId
  /** Options for `select` and `order` fields. */
  options?: readonly ToolPlusSelectOption[]
  /** Conditional visibility (master switches, strategy-dependent fields). */
  visibility?: ToolPlusFieldVisibility
  /** Values older versions stored for a `select`, mapped to what they mean now. */
  retired?: Readonly<Record<string, string>>
  /** Host RPC endpoint for `action` fields (channel-relative, e.g. `browser/detect`). */
  actionKey?: string
}

/** Tool tabs of the settings page; `fields: []` = no global settings. */
export interface ToolPlusTab {
  id: ToolPlusToolId
  labelKey: BashPlusLocaleKey
  /** Field names owned by this tool, in render order. */
  fields: readonly string[]
}

/** Identifiers of every tool tab. */
export type ToolPlusToolId =
  | 'web'
  | 'bash' | 'read' | 'writeEdit'
  | 'search'
  | 'compaction'

/** Field group ids -> locale key of the group heading. */
export const TOOL_PLUS_GROUP_LABELS: Record<string, BashPlusLocaleKey> = {
  cards: 'groupCards',
  performance: 'groupPerformance',
  officialTools: 'groupOfficialTools',
  // 「预设」组没有对应字段（内容来自 presets/status RPC，不是设置键），但它同样
  // 是「全局」tab 里的一个分组，标题走同一张表，避免第二处文案来源。
  timing: 'groupTiming',
  output: 'groupOutput',
  truncation: 'groupTruncation',
  bashDescription: 'groupBashDescription',
  commandHandling: 'groupCommandHandling',
  shellEnv: 'groupShellEnv',
  reading: 'groupReading',
  summary: 'groupSummary',
  fetch: 'groupFetch',
  images: 'groupImages',
  editMode: 'groupEditMode',
  guard: 'groupGuard',
  writing: 'groupWriting',
  grep: 'groupGrep',
  glob: 'groupGlob',
  ast: 'groupAst',
  compaction: 'groupCompaction',
  compactionWhen: 'groupCompactionWhen',
  compactionHow: 'groupCompactionHow',
  compactionKeep: 'groupCompactionKeep',
  compactionAdvanced: 'groupAdvanced',
}

/** Groups most users never need: they start folded, with only the heading showing. */
export const FOLDED_GROUPS: ReadonlySet<string> = new Set(['compactionAdvanced'])

/**
 * Every field of the plugin. The setting types below, the host schema, and the
 * resolved config (`settings.ts`) are all derived from this table: a new setting
 * is one entry here plus its two locale keys.
 */
const FIELDS = [
  // 全局 tab · 对话卡片分组：本插件的浏览器行组件接管全部八个工具的卡片（关掉回到官方行）
  { name: 'webCards', kind: 'boolean', default: true, labelKey: 'webCards', hintKey: 'webCardsHint', group: 'cards', tool: 'web' },
  // 全局 tab · 性能：搜索和读取慢，多半不是工具本身，而是杀毒软件在检查每个打开的文件；这里让用户自己测出来。
  { name: 'fileOpenProbe', kind: 'action', default: '', labelKey: 'fileOpenProbe', group: 'performance', tool: 'web', actionKey: 'files/openSpeed', about: [
    { titleKey: 'fileOpenAboutPurpose', textKey: 'fileOpenAboutPurposeText' },
    { titleKey: 'fileOpenAboutMethod', textKey: 'fileOpenAboutMethodText' },
    { titleKey: 'fileOpenAboutCases', rows: [['fileOpenCaseFirst', 'fileOpenCaseFirstCause'], ['fileOpenCaseAlways', 'fileOpenCaseAlwaysCause']] },
    { titleKey: 'fileOpenAboutTools', rows: [['fileOpenToolsMost', 'fileOpenToolsMostNames'], ['fileOpenToolsSome', 'fileOpenToolsSomeNames'], ['fileOpenToolsLeast', 'fileOpenToolsLeastNames']] },
    { titleKey: 'fileOpenAboutLimits', textKey: 'fileOpenAboutLimitsText' },
  ] },
  // 全局 tab · 官方工具：两个 Tool Plus 预设里关掉的 DSH 自带工具。有哪些可关由宿主现报，认得的才有说明，见 official-tools.ts。
  // 默认只关说明太长（定时任务）和多数人用不到的（插件管理），其余与官方预设一致。
  { name: 'officialToolsOff', kind: 'tools', default: ['plugin_manager', 'schedules'], labelKey: 'groupOfficialTools', hintKey: 'groupOfficialToolsHint', group: 'officialTools', tool: 'web' },

  // Bash: the description of a command
  { name: 'bashDescriptionRequired', kind: 'boolean', default: false, labelKey: 'bashDescriptionRequired', hintKey: 'bashDescriptionRequiredHint', group: 'bashDescription', tool: 'bash' },
  { name: 'bashDescriptionPrompt', kind: 'text', default: '', labelKey: 'bashDescriptionPrompt', hintKey: 'bashDescriptionPromptHint', group: 'bashDescription', tool: 'bash' },
  // Bash: timing & backgrounding
  { name: 'enableRunInBackground', kind: 'boolean', default: true, labelKey: 'enableRunInBackground', hintKey: 'enableRunInBackgroundHint', group: 'timing', tool: 'bash' },
  // Upstream waits 60s. Stay well below 120s: that is run_code's default limit, and a command still in the
  // foreground when it is reached is killed instead of moved to the background.
  { name: 'autoBackgroundMs', kind: 'number', default: 90_000, labelKey: 'autoBackgroundMs', hintKey: 'autoBackgroundMsHint', group: 'timing', tool: 'bash' },
  { name: 'defaultTimeoutMs', kind: 'number', default: 3_600_000, labelKey: 'defaultTimeoutMs', hintKey: 'defaultTimeoutMsHint', group: 'timing', tool: 'bash' },
  { name: 'maxTimeoutMs', kind: 'number', default: 0, labelKey: 'maxTimeoutMs', hintKey: 'maxTimeoutMsHint', group: 'timing', tool: 'bash' },
  { name: 'maxBackgroundJobs', kind: 'number', default: 15, labelKey: 'maxBackgroundJobs', hintKey: 'maxBackgroundJobsHint', group: 'timing', tool: 'bash' },
  // Bash: commands treated differently from the rest
  { name: 'interceptorEnabled', kind: 'boolean', default: false, labelKey: 'interceptorEnabled', hintKey: 'interceptorEnabledHint', group: 'commandHandling', tool: 'bash' },
  { name: 'rmSafe', kind: 'boolean', default: true, labelKey: 'rmSafe', hintKey: 'rmSafeHint', group: 'commandHandling', tool: 'bash' },
  // Bash: what a command finds in its shell. The settings page puts the editor of the init script below its switch.
  { name: 'nonInteractiveEnv', kind: 'boolean', default: true, labelKey: 'nonInteractiveEnv', hintKey: 'nonInteractiveEnvHint', group: 'shellEnv', tool: 'bash' },
  { name: 'snapshotEnabled', kind: 'boolean', default: true, labelKey: 'snapshotEnabled', hintKey: 'snapshotEnabledHint', group: 'shellEnv', tool: 'bash' },
  { name: 'bashInitEnabled', kind: 'boolean', default: true, labelKey: 'bashInitEnabled', hintKey: 'bashInitEnabledHint', group: 'shellEnv', tool: 'bash' },
  { name: 'useShellCommandWrapper', kind: 'boolean', default: false, labelKey: 'useShellCommandWrapper', hintKey: 'useShellCommandWrapperHint', tipKey: 'useShellCommandWrapperTip', group: 'shellEnv', tool: 'bash' },
  // Bash (output)
  { name: 'minimizerEnabled', kind: 'boolean', default: true, labelKey: 'minimizerEnabled', hintKey: 'minimizerEnabledHint', group: 'output', tool: 'bash' },
  { name: 'outputMaxBytes', kind: 'number', default: 51_200, labelKey: 'outputMaxBytes', hintKey: 'outputMaxBytesHint', group: 'output', tool: 'bash' },
  { name: 'outputSinkTailBytes', kind: 'number', default: 51_200, labelKey: 'outputSinkTailBytes', hintKey: 'outputSinkTailBytesHint', group: 'output', tool: 'bash' },
  { name: 'outputSinkHeadBytes', kind: 'number', default: 20_480, labelKey: 'outputSinkHeadBytes', hintKey: 'outputSinkHeadBytesHint', group: 'output', tool: 'bash' },
  // Bash: completion truncation
  { name: 'outputTruncateStrategy', kind: 'select', default: 'bytes', labelKey: 'outputTruncateStrategy', hintKey: 'outputTruncateStrategyHint', group: 'truncation', tool: 'bash', options: [
    { value: 'bytes', labelKey: 'optBytes' },
    { value: 'lines', labelKey: 'optLines' },
  ] },
  { name: 'outputTruncateTriggerBytes', kind: 'number', default: 10_240, labelKey: 'outputTruncateTriggerBytes', hintKey: 'outputTruncateTriggerBytesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'bytes' } } },
  { name: 'outputTruncateTriggerLines', kind: 'number', default: 100, labelKey: 'outputTruncateTriggerLines', hintKey: 'outputTruncateTriggerLinesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'lines' } } },
  { name: 'outputTruncateByteMode', kind: 'select', default: 'middle', labelKey: 'outputTruncateByteMode', hintKey: 'outputTruncateByteModeHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'bytes' } }, options: [
    { value: 'head', labelKey: 'optHead' },
    { value: 'tail', labelKey: 'optTail' },
    { value: 'middle', labelKey: 'optMiddle' },
  ] },
  { name: 'outputTruncateByteHeadBytes', kind: 'number', default: 4_096, labelKey: 'outputTruncateByteHeadBytes', hintKey: 'outputTruncateByteHeadBytesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'bytes' }, hideWhenSelect: { field: 'outputTruncateByteMode', value: 'tail' } } },
  { name: 'outputTruncateByteTailBytes', kind: 'number', default: 4_096, labelKey: 'outputTruncateByteTailBytes', hintKey: 'outputTruncateByteTailBytesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'bytes' }, hideWhenSelect: { field: 'outputTruncateByteMode', value: 'head' } } },
  { name: 'outputTruncateLineMode', kind: 'select', default: 'middle', labelKey: 'outputTruncateLineMode', hintKey: 'outputTruncateLineModeHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'lines' } }, options: [
    { value: 'head', labelKey: 'optHead' },
    { value: 'tail', labelKey: 'optTail' },
    { value: 'middle', labelKey: 'optMiddle' },
  ] },
  { name: 'outputTruncateLineHeadLines', kind: 'number', default: 50, labelKey: 'outputTruncateLineHeadLines', hintKey: 'outputTruncateLineHeadLinesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'lines' }, hideWhenSelect: { field: 'outputTruncateLineMode', value: 'tail' } } },
  { name: 'outputTruncateLineTailLines', kind: 'number', default: 100, labelKey: 'outputTruncateLineTailLines', hintKey: 'outputTruncateLineTailLinesHint', group: 'truncation', tool: 'bash', visibility: { requiresSelect: { field: 'outputTruncateStrategy', value: 'lines' }, hideWhenSelect: { field: 'outputTruncateLineMode', value: 'head' } } },
  // Read: 读取基础（OMP readLineNumbers/read.defaultLimit）
  { name: 'readDefaultLimit', kind: 'number', default: 300, labelKey: 'readDefaultLimit', hintKey: 'readDefaultLimitHint', group: 'reading', tool: 'read' },
  { name: 'readLineNumbers', kind: 'boolean', default: false, labelKey: 'readLineNumbers', hintKey: 'readLineNumbersHint', group: 'reading', tool: 'read' },
  { name: 'readConcurrentSafe', kind: 'boolean', default: true, labelKey: 'readConcurrentSafe', hintKey: 'readConcurrentSafeHint', group: 'reading', tool: 'read' },
  // Read: 代码摘要（readSummarizeEnabled 主开关 + 从属字段）
  { name: 'readSummarizeEnabled', kind: 'boolean', default: true, labelKey: 'readSummarizeEnabled', hintKey: 'readSummarizeEnabledHint', group: 'summary', tool: 'read' },
  { name: 'readSummarizeProse', kind: 'boolean', default: false, labelKey: 'readSummarizeProse', hintKey: 'readSummarizeProseHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  { name: 'readSummarizeMinBodyLines', kind: 'number', default: 4, labelKey: 'readSummarizeMinBodyLines', hintKey: 'readSummarizeMinBodyLinesHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  { name: 'readSummarizeMinCommentLines', kind: 'number', default: 6, labelKey: 'readSummarizeMinCommentLines', hintKey: 'readSummarizeMinCommentLinesHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  { name: 'readSummarizeMinTotalLines', kind: 'number', default: 100, labelKey: 'readSummarizeMinTotalLines', hintKey: 'readSummarizeMinTotalLinesHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  { name: 'readSummarizeUnfoldUntil', kind: 'number', default: 50, labelKey: 'readSummarizeUnfoldUntil', hintKey: 'readSummarizeUnfoldUntilHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  { name: 'readSummarizeUnfoldLimit', kind: 'number', default: 100, labelKey: 'readSummarizeUnfoldLimit', hintKey: 'readSummarizeUnfoldLimitHint', group: 'summary', tool: 'read', visibility: { requiresEnabled: 'readSummarizeEnabled' } },
  // Read: 抓取（fetchEnabled 主开关 + 超时联动）
  { name: 'fetchEnabled', kind: 'boolean', default: true, labelKey: 'fetchEnabled', hintKey: 'fetchEnabledHint', group: 'fetch', tool: 'read' },
  { name: 'fetchMaxTimeoutSeconds', kind: 'number', default: 0, labelKey: 'fetchMaxTimeoutSeconds', hintKey: 'fetchMaxTimeoutSecondsHint', group: 'fetch', tool: 'read', visibility: { requiresEnabled: 'fetchEnabled' } },
  { name: 'fetchReader', kind: 'select', default: 'auto', labelKey: 'fetchReader', hintKey: 'fetchReaderHint', group: 'fetch', tool: 'read', visibility: { requiresEnabled: 'fetchEnabled' }, options: [
    { value: 'auto', labelKey: 'optReaderAuto' },
    { value: 'parallel', labelKey: 'optReaderParallel' },
    { value: 'jina', labelKey: 'optReaderJina' },
    { value: 'browser', labelKey: 'optReaderBrowser' },
  ], retired: { native: 'auto', trafilatura: 'auto', lynx: 'auto' } },
  { name: 'browserReaderEnabled', kind: 'boolean', default: true, labelKey: 'browserReaderEnabled', hintKey: 'browserReaderEnabledHint', group: 'fetch', tool: 'read', visibility: { requiresEnabled: 'fetchEnabled' } },
  { name: 'browserProbe', kind: 'action', default: '', labelKey: 'browserProbe', hintKey: 'browserProbeHint', group: 'fetch', tool: 'read', actionKey: 'browser/detect', visibility: { requiresEnabled: 'browserReaderEnabled' } },
  // Read: 图片（拍板#22 融合 + 2026-08-28 配置扩充：新键默认全=上游常量，不配零行为变化）
  { name: 'imagesBlockImages', kind: 'boolean', default: false, labelKey: 'imagesBlockImages', hintKey: 'imagesBlockImagesHint', group: 'images', tool: 'read' },
  { name: 'imagesAutoResize', kind: 'boolean', default: true, labelKey: 'imagesAutoResize', hintKey: 'imagesAutoResizeHint', group: 'images', tool: 'read', visibility: { requiresDisabled: 'imagesBlockImages' } },
  { name: 'imagesResizeMaxSide', kind: 'number', default: 1568, labelKey: 'imagesResizeMaxSide', hintKey: 'imagesResizeMaxSideHint', group: 'images', tool: 'read', visibility: { requiresEnabled: 'imagesAutoResize' } },
  { name: 'imagesResizeMaxBytes', kind: 'number', default: 500 * 1024, labelKey: 'imagesResizeMaxBytes', hintKey: 'imagesResizeMaxBytesHint', group: 'images', tool: 'read', visibility: { requiresEnabled: 'imagesAutoResize' } },
  { name: 'imagesResizeMinSide', kind: 'number', default: 200, labelKey: 'imagesResizeMinSide', hintKey: 'imagesResizeMinSideHint', group: 'images', tool: 'read', visibility: { requiresEnabled: 'imagesAutoResize' } },
  { name: 'imagesResizeJpegQuality', kind: 'number', default: 80, labelKey: 'imagesResizeJpegQuality', hintKey: 'imagesResizeJpegQualityHint', group: 'images', tool: 'read', visibility: { requiresEnabled: 'imagesAutoResize' } },
  { name: 'imagesExcludeWebp', kind: 'boolean', default: false, labelKey: 'imagesExcludeWebp', hintKey: 'imagesExcludeWebpHint', group: 'images', tool: 'read', visibility: { requiresDisabled: 'imagesBlockImages' } },
  { name: 'imagesInputMaxBytes', kind: 'number', default: 20 * 1024 * 1024, labelKey: 'imagesInputMaxBytes', hintKey: 'imagesInputMaxBytesHint', group: 'images', tool: 'read', visibility: { requiresDisabled: 'imagesBlockImages' } },
  // Write / Edit: 编辑模式（editMode 主控 + fuzzy/enforceSeen 关联）
  { name: 'editMode', kind: 'select', default: 'replace', labelKey: 'editMode', hintKey: 'editModeHint', group: 'editMode', tool: 'writeEdit', options: [
    { value: 'replace', labelKey: 'optReplace' },
    { value: 'patch', labelKey: 'optPatch' },
    { value: 'hashline', labelKey: 'optHashline' },
    { value: 'apply_patch', labelKey: 'optApplyPatch' },
    { value: 'sloppy', labelKey: 'optSloppy' },
  ] },
  { name: 'editFuzzyMatch', kind: 'boolean', default: true, labelKey: 'editFuzzyMatch', hintKey: 'editFuzzyMatchHint', group: 'editMode', tool: 'writeEdit', visibility: { requiresSelect: { field: 'editMode', value: ['replace', 'patch'] } } },
  { name: 'editFuzzyThreshold', kind: 'number', default: 0.95, labelKey: 'editFuzzyThreshold', hintKey: 'editFuzzyThresholdHint', group: 'editMode', tool: 'writeEdit', visibility: { requiresEnabled: 'editFuzzyMatch' } },
  { name: 'editEnforceSeenLines', kind: 'boolean', default: false, labelKey: 'editEnforceSeenLines', hintKey: 'editEnforceSeenLinesHint', group: 'editMode', tool: 'writeEdit', visibility: { requiresSelect: { field: 'editMode', value: 'hashline' } } },
  // Write / Edit: 文件守卫（全模式通用）
  { name: 'editBlockAutoGenerated', kind: 'boolean', default: true, labelKey: 'editBlockAutoGenerated', hintKey: 'editBlockAutoGeneratedHint', group: 'guard', tool: 'writeEdit' },
  // Write / Edit: 写入（文件被占用时怎么办，见 docs/reference/write-retry.md）
  { name: 'writeRetryEnabled', kind: 'boolean', default: true, labelKey: 'writeRetryEnabled', hintKey: 'writeRetryEnabledHint', tipKey: 'writeRetryTip', group: 'writing', tool: 'writeEdit' },
  { name: 'writeRetryCount', kind: 'number', default: 3, wholeBetween: [0, 10], labelKey: 'writeRetryCount', hintKey: 'writeRetryCountHint', tipKey: 'writeRetryCountTip', group: 'writing', tool: 'writeEdit', visibility: { requiresEnabled: 'writeRetryEnabled' } },
  // 搜索 tab：grep、glob 与两个 ast 工具各一组。它们单独成页时每页只有一到四项，页签条却放不下了。
  // Grep（grep.* 键）
  { name: 'grepContextBefore', kind: 'number', default: 1, labelKey: 'grepContextBefore', hintKey: 'grepContextBeforeHint', group: 'grep', tool: 'search' },
  { name: 'grepContextAfter', kind: 'number', default: 3, labelKey: 'grepContextAfter', hintKey: 'grepContextAfterHint', group: 'grep', tool: 'search' },
  // 搜索默认值开关（grep/glob 未显式传参时的默认；默认=现状硬编码 true，
  //      不配零行为变化；显式传参始终优先）
  { name: 'grepCaseDefault', kind: 'boolean', default: true, labelKey: 'grepCaseDefault', hintKey: 'grepCaseDefaultHint', group: 'grep', tool: 'search' },
  { name: 'grepGitignoreDefault', kind: 'boolean', default: true, labelKey: 'grepGitignoreDefault', hintKey: 'grepGitignoreDefaultHint', group: 'grep', tool: 'search' },
  // Glob
  { name: 'globGitignoreDefault', kind: 'boolean', default: true, labelKey: 'globGitignoreDefault', hintKey: 'globGitignoreDefaultHint', group: 'glob', tool: 'search' },
  { name: 'globHiddenDefault', kind: 'boolean', default: true, labelKey: 'globHiddenDefault', hintKey: 'globHiddenDefaultHint', group: 'glob', tool: 'search' },
  // 结果条数：默认值与夹取上限分成两个键（用户拍板 2026-11-22）。
  // 默认 100（比上游 200 更省 token，与 Anthropic 官方 Glob 的 100 条一致），
  // 上限 200（上游值）：模型不传参拿 100 条，显式要更多时才允许到 200，超过 200 被夹并说明。
  { name: 'globLimitDefault', kind: 'number', default: 100, labelKey: 'globLimitDefault', hintKey: 'globLimitDefaultHint', tipKey: 'globLimitDefaultTip', group: 'glob', tool: 'search' },
  { name: 'globLimitMax', kind: 'number', default: 200, labelKey: 'globLimitMax', hintKey: 'globLimitMaxHint', tipKey: 'globLimitMaxTip', group: 'glob', tool: 'search' },
  // AST 工具启用开关（OMP settings-schema "Available Tools" 组）
  // 两个 ast 工具都默认关闭：ast_grep 与上游一致；ast_edit 是本地偏离（上游默认开），
  // 因为 909 个会话 17.4 万次调用里只用了 21 次，关掉每个会话省约 271 token。
  // glob/grep 不设开关，恒注册。
  { name: 'astGrepEnabled', kind: 'boolean', default: false, labelKey: 'astGrepEnabled', hintKey: 'astGrepEnabledHint', group: 'ast', tool: 'search' },
  { name: 'astEditEnabled', kind: 'boolean', default: false, labelKey: 'astEditEnabled', hintKey: 'astEditEnabledHint', group: 'ast', tool: 'search' },

  // 压缩 tab：本插件的两个预设，以及打开了开关的其他预设（src/compaction/）。默认关：关着时走的就是官方代码。
  // 分组照用户会问的问题排：什么时候压缩（触发条件）、怎么压缩（压缩策略）、保留什么（内容保留）；平时不用动的收进「高级设置」。
  { name: 'compactionEnabled', kind: 'boolean', default: false, labelKey: 'compactionEnabled', hintKey: 'compactionEnabledHint', group: 'compaction', tool: 'compaction' },
  // 上游是两个互相覆盖的数字（thresholdPercent / thresholdTokens）；这里先选一种，再填那一个数。
  { name: 'compactionTrigger', kind: 'select', default: 'tokens', labelKey: 'compactionTrigger', hintKey: 'compactionTriggerHint', group: 'compactionWhen', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' }, options: [
    { value: 'preset', labelKey: 'optTriggerPreset' },
    { value: 'percent', labelKey: 'optTriggerPercent' },
    { value: 'tokens', labelKey: 'optTriggerTokens' },
  ] },
  { name: 'compactionTriggerPercent', kind: 'number', default: 80, labelKey: 'compactionTriggerPercent', hintKey: 'compactionTriggerPercentHint', group: 'compactionWhen', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresSelect: { field: 'compactionTrigger', value: 'percent' } } },
  { name: 'compactionTriggerTokens', kind: 'number', default: 420_000, labelKey: 'compactionTriggerTokens', hintKey: 'compactionTriggerTokensHint', group: 'compactionWhen', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresSelect: { field: 'compactionTrigger', value: 'tokens' } } },
  { name: 'compactionWriteAhead', kind: 'boolean', default: true, labelKey: 'compactionWriteAhead', hintKey: 'compactionWriteAheadHint', tipKey: 'compactionWriteAheadTip', group: 'compactionWhen', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  { name: 'compactionMethods', kind: 'order', default: ['handoff', 'soft', 'shake'], labelKey: 'compactionMethods', hintKey: 'compactionMethodsHint', group: 'compactionHow', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' },
    // 快慢和多少的依据是 docs/reference/compaction.md 的实测；重测后次序变了，两处一起改。
    comparison: { points: ['compactPointModel', 'compactPointSpeed', 'compactPointRoom', 'compactPointDetail'], noteKey: 'compactComparisonNote' }, options: [
    { value: 'handoff', labelKey: 'optCompactHandoff', hintKey: 'optCompactHandoffHint', traits: ['compactHandoffModel', 'compactHandoffSpeed', 'compactSummaryRoom', 'compactHandoffDetail'] },
    { value: 'soft', labelKey: 'optCompactSoft', hintKey: 'optCompactSoftHint', traits: ['compactSoftModel', 'compactSoftSpeed', 'compactSummaryRoom', 'compactSoftDetail'] },
    { value: 'shake', labelKey: 'optCompactShake', hintKey: 'optCompactShakeHint', traits: ['compactShakeModel', 'compactShakeSpeed', 'compactShakeRoom', 'compactShakeDetail'] },
  ] },
  { name: 'compactionSoftModel', kind: 'model', default: '', labelKey: 'compactionSoftModel', hintKey: 'compactionSoftModelHint', group: 'compactionHow', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresOption: { field: 'compactionMethods', value: 'soft' } } },
  { name: 'compactionKeepTokens', kind: 'number', default: 20_000, labelKey: 'compactionKeepTokens', hintKey: 'compactionKeepTokensHint', tipKey: 'compactionKeepTokensTip', group: 'compactionKeep', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  { name: 'compactionDropSupersededReads', kind: 'boolean', default: true, labelKey: 'compactionDropSupersededReads', hintKey: 'compactionDropSupersededReadsHint', tipKey: 'compactionDropSupersededReadsTip', group: 'compactionKeep', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  // 上游没有这一项。
  { name: 'compactionHistoryPath', kind: 'boolean', default: true, labelKey: 'compactionHistoryPath', hintKey: 'compactionHistoryPathHint', tipKey: 'compactionHistoryPathTip', group: 'compactionKeep', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  // 0 = 用 OMP 的公式（触发位置的 1/8，夹在 8192 到 32000 之间）；OMP 自己没有把它做成设置。
  { name: 'compactionWriteAheadTokens', kind: 'number', default: 0, labelKey: 'compactionWriteAheadTokens', hintKey: 'compactionWriteAheadTokensHint', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionWriteAhead' } },
  // 上游没有单独的数：交接文档和手动压缩固定重试 2 次，自动写摘要跟随全局的 10 次。这里合成一个，默认取 DSH 主对话的 5 次。
  { name: 'compactionRetryCount', kind: 'number', default: 5, wholeBetween: [0, 10], labelKey: 'compactionRetryCount', hintKey: 'compactionRetryCountHint', tipKey: 'compactionRetryCountTip', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  // 0 = 用模型自己的最大输出。上游固定 13,107（摘要）和 16,384（交接文档），思考也算在内，写不完就整次作废。
  { name: 'compactionSummaryMaxTokens', kind: 'number', default: 0, labelKey: 'compactionSummaryMaxTokens', hintKey: 'compactionSummaryMaxTokensHint', tipKey: 'compactionSummaryMaxTokensTip', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled' } },
  // 0 = 不限时（上游默认）。
  { name: 'compactionHandoffTimeoutSeconds', kind: 'number', default: 0, labelKey: 'compactionHandoffTimeoutSeconds', hintKey: 'compactionHandoffTimeoutSecondsHint', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresOption: { field: 'compactionMethods', value: 'handoff' } } },
  // 下面两项只有 soft 读。输出上限 0 = 不截断（用户拍板；上游写死 2000 字符）。
  { name: 'compactionSoftOutputMaxChars', kind: 'number', default: 0, labelKey: 'compactionSoftOutputMaxChars', hintKey: 'compactionSoftOutputMaxCharsHint', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresOption: { field: 'compactionMethods', value: 'soft' } } },
  { name: 'compactionSoftThinking', kind: 'boolean', default: true, labelKey: 'compactionSoftThinking', hintKey: 'compactionSoftThinkingHint', group: 'compactionAdvanced', tool: 'compaction', visibility: { requiresEnabled: 'compactionEnabled', requiresOption: { field: 'compactionMethods', value: 'soft' } } },
] as const satisfies readonly ToolPlusField[]

export const TOOL_PLUS_FIELDS: readonly ToolPlusField[] = FIELDS

/** The fields that hold a setting; `action` fields are buttons. */
export const TOOL_PLUS_SETTING_FIELDS = TOOL_PLUS_FIELDS.filter(field => field.kind !== 'action')

type SettingField = Exclude<(typeof FIELDS)[number], { kind: 'action' }>
type SettingValue<F> =
  F extends { kind: 'boolean' } ? boolean
    : F extends { kind: 'number' } ? number
      : F extends { kind: 'model' | 'text' } ? string
        : F extends { kind: 'tools' } ? readonly string[]
        : F extends { kind: 'order'; options: readonly { value: infer V }[] } ? readonly V[]
          : F extends { options: readonly { value: infer V }[] } ? V : never

/** Every setting of the plugin by key, typed from {@link TOOL_PLUS_FIELDS}. */
export type ToolPlusSettings = { [F in SettingField as F['name']]: SettingValue<F> }

/** The ways to compact a conversation. */
export type CompactionMethodId = ToolPlusSettings['compactionMethods'][number]

/** Tool tabs in nav order, each with its label. The plugin-wide one leads; its label key keeps the historical name. */
const TAB_LABELS = {
  web: 'tabWeb',
  bash: 'tabBash',
  read: 'tabRead',
  writeEdit: 'tabWriteEdit',
  search: 'tabSearch',
  compaction: 'tabCompaction',
} as const satisfies Record<ToolPlusToolId, BashPlusLocaleKey>

export const TOOL_PLUS_TABS: readonly ToolPlusTab[] = Object.entries(TAB_LABELS).map(([id, labelKey]) => ({
  id: id as ToolPlusToolId,
  labelKey,
  fields: TOOL_PLUS_FIELDS.filter(field => field.tool === id).map(field => field.name),
}))

/** Sub-pages of the Bash tab, in strip order. */
export type BashSubtab = 'behavior' | 'output' | 'commands'

export const BASH_SUBTABS: readonly { id: BashSubtab; labelKey: BashPlusLocaleKey }[] = [
  { id: 'behavior', labelKey: 'cmdSubtabBehavior' },
  { id: 'output', labelKey: 'cmdSubtabOutput' },
  { id: 'commands', labelKey: 'cmdSubtabCommands' },
]

const BASH_OUTPUT_GROUPS = new Set(['output', 'truncation'])

/** Sub-page a Bash field sits on. A group nobody placed lands on the first page rather than on none. */
export function bashSubtabOf(field: ToolPlusField): BashSubtab {
  return BASH_OUTPUT_GROUPS.has(field.group) ? 'output' : 'behavior'
}

/** Look up one field definition by its schema key. */
export function toolPlusField(name: string): ToolPlusField | undefined {
  return TOOL_PLUS_FIELDS.find(field => field.name === name)
}

/** Whether a field has a say while the others are set as `valueOf` tells. */
export function isFieldShown(field: ToolPlusField, valueOf: (name: string) => ToolPlusFieldValue | undefined): boolean {
  const { requiresEnabled, requiresDisabled, requiresSelect, requiresOption, hideWhenSelect } = field.visibility ?? {}
  if (requiresEnabled !== undefined) {
    // A switch that is itself hidden opens nothing, whatever it is set to.
    const gate = toolPlusField(requiresEnabled)
    if (gate === undefined || !isFieldShown(gate, valueOf) || valueOf(gate.name) !== true) return false
  }
  if (requiresDisabled !== undefined && valueOf(requiresDisabled) !== false) return false
  if (requiresOption !== undefined && !(valueOf(requiresOption.field) as readonly string[]).includes(requiresOption.value)) return false
  if (requiresSelect !== undefined && !([requiresSelect.value].flat() as unknown[]).includes(valueOf(requiresSelect.field))) return false
  return hideWhenSelect === undefined || valueOf(hideWhenSelect.field) !== hideWhenSelect.value
}
