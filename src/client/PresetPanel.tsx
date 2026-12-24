/**
 * 设置页「全局」tab 的第二个分组：**选一份预设、选一份模板、看两件事**。
 *
 * 交互（用户定稿）：
 *   ① 两个选择器 —— 「预设」挑一份既有预设，「对比模板」挑我们随包的哪个模板；
 *   ② 两个状态点 —— 工具行是否已接入本插件（绿/黄/红），以及内容与所选模板
 *      差多少（绿/黄/红）；
 *   ③ 有差异时点「查看差异」开一个弹窗，逐行列出两边各自的值；
 *   ④ 动作按钮与结果行照旧（更新只动冲突行，重置整份覆盖并先备份）。
 *
 * 刻意不显示预设描述（太占地方），也不在正文里铺开差异清单（那是弹窗的活）。
 *
 * 设计约束（设置页是产品界面）：控件来自 `controls.tsx`，下拉和弹窗用宿主的
 * `Menu`、`Modal`，颜色只用 `--dsw-alias-*` token（状态点是
 * `state-{success,warn,error}-primary`），动效只用 opacity/transform、
 * `prefers-reduced-motion` 下全关；文案里不出现破折号。
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular,
  Menu,
  Modal,
  Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { TOOL_PLUS_GROUP_LABELS } from '../config/fields.ts'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import { ConfirmSwap, ControlButton } from './controls.tsx'
import { useStylesheet } from './dom.ts'
import { InfoGlyph, useHint } from './tooltip.tsx'
import type { BashPlusLocaleKey } from './locales.ts'
import {
  PRESET_ACTION_ENDPOINT,
  PRESET_COMPARE_ENDPOINT,
  PRESET_STATUS_ENDPOINT,
  type PresetActionPayload,
  type PresetActionResultValue,
  type PresetActionValue,
  type PresetComparePayload,
  type PresetCompareValue,
  type PresetStatusListValue,
  type PresetStatusValue,
  type PresetTemplateValue,
} from '../rpc/presets.ts'
import {
  presetActionHint,
  presetActionNeedsConfirm,
  presetActionText,
  presetActions,
  presetCompareIndicator,
  presetConfirmText,
  presetDiffRows,
  presetLabel,
  presetNotes,
  presetPendingText,
  presetResultText,
  presetToolIndicator,
  resolveSelectedPresetId,
  resolveSelectedTemplateId,
} from './preset-panel.ts'

/**
 * 这个分组自有的少量样式：差异弹窗的表格，以及详情块的节奏。
 * 选择器和按钮走公用控件；颜色一律宿主 token。
 */
const CSS = `
.tpp-detail{display:flex;flex-direction:column;gap:6px;padding:8px 0 10px}
.tpp-head{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap}
.tpp-info{flex:1;min-width:min(100%,240px);display:flex;flex-direction:column}
.tpp-name{font-size:14px;font-weight:400;line-height:20px;color:var(--dsw-alias-label-primary)}
.tpp-id{font-family:var(--ds-font-family-code);font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.tpp-body{margin:0;max-width:65ch;font-size:12px;font-weight:400;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.tpp-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.tpp-status{display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.tpp-indicator{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.tpp-diffButton{margin-left:auto}
.tpp-state{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.tpp-diffBody{max-height:min(62vh,560px);overflow:auto}
.tpp-diffTable{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px;line-height:18px}
.tpp-diffTable th{position:sticky;top:0;padding:8px 10px;text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.tpp-diffTable th:nth-child(1){width:52%}
.tpp-diffTable th:nth-child(2),.tpp-diffTable th:nth-child(3){width:24%}
.tpp-diffTable td{padding:8px 10px;vertical-align:top;color:var(--dsw-alias-label-primary);border-top:1px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere}
.tpp-diffPath{font-family:var(--ds-font-family-code);font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.tpp-diffDialog.tpp-diffDialog{width:min(880px,92vw);max-width:min(880px,92vw)}
`

/** 一个动作按钮；它会做什么，悬停或聚焦时说明。 */
function PresetActionButton(props: { label: string; hint: string; recommended?: string; disabled: boolean; onClick: () => void }): ReactNode {
  const { label, hint, recommended, disabled, onClick } = props
  const { anchor, card } = useHint(hint)
  return (
    <>
      <ControlButton disabled={disabled} onClick={onClick} {...anchor} {...{ 'aria-description': hint }}>
        {label}
        {recommended === undefined ? null : <Tag tone="success">{recommended}</Tag>}
        <InfoGlyph />
      </ControlButton>
      {card}
    </>
  )
}

/** 面板加载阶段；`unavailable` = 读不到状态（不可用时静默降级）。 */
type PresetPhase = 'loading' | 'ready' | 'unavailable'

/** 打开中的选择器（同时最多一个）。 */
type OpenPicker = 'preset' | 'template' | null

/** Render the preset group: two pickers, two status dots, diff dialog, actions. */
export function PresetPanel(props: { t: (key: BashPlusLocaleKey) => string }): ReactNode {
  const { t } = props
  const [phase, setPhase] = useState<PresetPhase>('loading')
  const [presets, setPresets] = useState<readonly PresetStatusValue[]>([])
  const [templates, setTemplates] = useState<readonly PresetTemplateValue[]>([])
  /**
   * 本部署有没有可编辑的 profile（宿主 `configEditor` 是否在场）。没有时面板
   * 只读 —— 一个动作都不给，说明行会讲清原因。
   */
  const [writable, setWritable] = useState(true)
  /**
   * 旧版目录机制留下的 `~/.dsh/.agent-presets`（0.1.7 起没有任何代码读它）。
   * 只作为"可以安全删除"的提示展示，不参与任何读写。
   */
  const [legacyRoot, setLegacyRoot] = useState<string | undefined>(undefined)
  const [presetId, setPresetId] = useState<string | undefined>(undefined)
  const [templateId, setTemplateId] = useState<string | undefined>(undefined)
  /** 用户手动挑过模板之后就不再自动跟随预设（否则他刚选的会被覆盖掉）。 */
  const [templatePinned, setTemplatePinned] = useState(false)
  const [compare, setCompare] = useState<PresetCompareValue | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [openPicker, setOpenPicker] = useState<OpenPicker>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, { ok: boolean; text: string } | null>>({})
  /** 待二次确认的动作：`align` / `rebase` / `revert` 会动到已有内容，都得先问一句。 */
  const [confirming, setConfirming] = useState<PresetActionValue | null>(null)
  /** 动作结果所在的节点：它出现在卡片底部，常在视口之外，出现时要滚进来。 */
  const attentionRef = useRef<HTMLElement | null>(null)
  /** 动过一次动作就加一：比较结果据此重拉（内容变了）。 */
  const [revision, setRevision] = useState(0)

  useStylesheet('tool-plus-preset-panel', CSS)

  // 选中的预设变了（数据刷新、下拉切换）时，上一份的确认不能留着。
  useEffect(() => { setConfirming(null) }, [presetId])

  /** 拉一次预设状态 + 可选模板；任何失败都降级为「不可用」，不进控制台刷屏。 */
  const refresh = useCallback(async (): Promise<void> => {
    try {
      const result = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, PRESET_STATUS_ENDPOINT, {})
      const value = result.ok ? result.value as PresetStatusListValue | undefined : undefined
      if (value === undefined || !Array.isArray(value.presets)) {
        setPhase('unavailable')
        return
      }
      // 宿主已经把我们声明的两份（无论 roster 里有没有）按 ours 排在前面，
      // 客户端不再合成"未安装"行：那种行现在写不了，只会误导。
      setPresets(value.presets)
      setTemplates(Array.isArray(value.templates) ? value.templates : [])
      setWritable(value.writable !== false)
      setLegacyRoot(typeof value.legacyPresetRoot === 'string' && value.legacyPresetRoot.length > 0 ? value.legacyPresetRoot : undefined)
      setPhase('ready')
    } catch {
      setPhase('unavailable')
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  // 选中项按数据回落：默认选随包那份；模板默认跟同名模板（ptc 就比 ptc），
  // 用户手动挑过之后不再跟随。
  useEffect(() => { setPresetId(current => resolveSelectedPresetId(presets, current)) }, [presets])
  useEffect(() => {
    setTemplateId(current => resolveSelectedTemplateId(templates, templatePinned ? current : undefined, presetId))
  }, [templates, presetId, templatePinned])

  /** 动作结果在卡片底部，用户可能根本看不到；一出现就平滑滚进视野，免得以为点了没反应。 */
  const resultText = presetId === undefined ? undefined : results[presetId]?.text
  useEffect(() => {
    if (resultText === undefined) return
    attentionRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [resultText])

  /** 比较当前这对（预设 × 模板）。只读，失败即无比较结果（两个点回到"检查中"）。 */
  useEffect(() => {
    if (presetId === undefined || templateId === undefined) {
      setCompare(null)
      return
    }
    let cancelled = false
    setCompare(null)
    void (async () => {
      try {
        const result = await createWebConnectionRpc().call(TOOL_PLUS_RPC_CHANNEL, PRESET_COMPARE_ENDPOINT, {
          presetId,
          templateId,
        } satisfies PresetComparePayload)
        if (!cancelled) setCompare(result.ok ? result.value as PresetCompareValue : null)
      } catch {
        if (!cancelled) setCompare(null)
      }
    })()
    return () => { cancelled = true }
  }, [presetId, templateId, revision])

  /** 执行一个动作；成功后重新拉状态与比较（结果行保留，直到下一次动作）。 */
  const runAction = useCallback((preset: PresetStatusValue, action: PresetActionValue): void => {
    setConfirming(null)
    setBusyId(preset.id)
    setResults(prev => ({ ...prev, [preset.id]: null }))
    void (async () => {
      try {
        const result = await createWebConnectionRpc().call(
          TOOL_PLUS_RPC_CHANNEL,
          PRESET_ACTION_ENDPOINT,
          { id: preset.id, action, templateId } satisfies PresetActionPayload,
        )
        if (!result.ok) {
          setResults(prev => ({
            ...prev,
            [preset.id]: {
              ok: false,
              text: presetResultText(t, {
                ok: false,
                changed: false,
                changes: [],
                reason: result.error.message,
              }, action),
            },
          }))
          return
        }
        const value = result.value as PresetActionResultValue
        setResults(prev => ({ ...prev, [preset.id]: { ok: value.ok, text: presetResultText(t, value, action) } }))
        if (value.ok) {
          void refresh()
          setRevision(current => current + 1)
        }
      } catch {
        setResults(prev => ({ ...prev, [preset.id]: { ok: false, text: t('presetUnavailable') } }))
      } finally {
        setBusyId(null)
      }
    })()
  }, [t, refresh, templateId])

  const selected = presets.find(preset => preset.id === presetId)
  const selectedTemplate = templates.find(template => template.id === templateId)
  const selectedTemplateLabel = selectedTemplate === undefined ? t('presetEmpty') : presetLabel(selectedTemplate)
  const toolDot = presetToolIndicator(t, compare)
  const compareDot = presetCompareIndicator(t, compare)
  const diffRows = presetDiffRows(t, compare)
  const canDiff = compare !== null && compare.items.length > 0

  /** 一个选择器行：标题 + 宿主药丸下拉。 */
  const picker = (
    key: Exclude<OpenPicker, null>,
    title: string,
    current: string,
    options: readonly { id: string; label: string }[],
    onPick: (id: string) => void,
  ): ReactNode => (
    <div className="tp-row">
      <div className="tp-rowText">
        <div className="tp-rowTitle">{title}</div>
      </div>
      <Menu
        className="tp-selectAnchor"
        open={openPicker === key}
        portal
        align="end"
        onClose={() => setOpenPicker(null)}
        selectedId={current}
        onSelect={(id) => { onPick(id); setOpenPicker(null) }}
        items={options}
        anchor={(
          <button
            type="button"
            className="tp-selectTrigger"
            aria-haspopup="menu"
            aria-expanded={openPicker === key}
            onClick={() => { setConfirming(null); setOpenPicker(open => (open === key ? null : key)) }}
          >
            <span>{current}</span>
            <IconChevronDownOutlineRegular className="tp-selectChevron" />
          </button>
        )}
      />
    </div>
  )

  /** 选中那份的详情：名称/来源 → 动作 → 说明 → 待改 → 结果。二次确认就地换掉那排按钮。 */
  const detail = (preset: PresetStatusValue): ReactNode => {
    const notes = presetNotes(t, preset, writable)
    const actions = presetActions(preset, writable)
    const pending = presetPendingText(t, preset)
    const result = results[preset.id] ?? null
    const running = busyId === preset.id
    const templateLabel = selectedTemplateLabel
    return (
      <div className="tpp-detail" key={preset.id}>
        <div className="tpp-head">
          <div className="tpp-info">
            <div className="tpp-name">{preset.name ?? preset.id}</div>
            <div className="tpp-id">{preset.id}</div>
          </div>
          {actions.length > 0
            ? (
              <ConfirmSwap
                className="tpp-actions"
                question={confirming === null ? null : {
                  text: presetConfirmText(t, preset, confirming, templateLabel),
                  yes: t('presetConfirmYes'),
                  no: t('presetConfirmNo'),
                  onYes: () => runAction(preset, confirming),
                  onNo: () => setConfirming(null),
                }}
              >
                {actions.map(action => (
                  <PresetActionButton
                    key={action}
                    label={running ? t('presetActionWorking') : presetActionText(t, action)}
                    hint={presetActionHint(t, action, preset, templateLabel)}
                    recommended={action === 'rebase' && preset.followOfficial && !running ? t('presetRecommended') : undefined}
                    disabled={running}
                    // 最小更新是纯加法，直接执行；其余先问。
                    onClick={() => { if (presetActionNeedsConfirm(action)) setConfirming(action); else runAction(preset, action) }}
                  />
                ))}
              </ConfirmSwap>
            )
            : null}
        </div>
        {notes.map((note, index) => (
          <p className="tpp-body" key={`${preset.id}-note-${index}`}>{note}</p>
        ))}
        {/* 一个位置按优先级轮转：动作结果 > 待改摘要。 */}
        {result !== null
          ? (
            <p className="tp-actionResult" role="status" data-state={result.ok ? 'ok' : 'error'} ref={(node: HTMLElement | null) => { attentionRef.current = node }}>
              {result.text}
            </p>
          )
          : null}
        {result === null && pending !== null ? <p className="tpp-state">{pending}</p> : null}
      </div>
    )
  }

  return (
    <section className="tps-group">
      <h4 className="tps-groupTitle">{t(TOOL_PLUS_GROUP_LABELS.preset ?? 'groupPresets')}</h4>
      <div className="tps-card">
        {phase === 'unavailable'
          ? <p className="tpp-state" role="status">{t('presetUnavailable')}</p>
          : null}
        {phase === 'loading' ? <p className="tpp-state">{t('presetLoading')}</p> : null}
        {phase === 'ready' && presets.length === 0
          ? <p className="tpp-state">{t('presetEmpty')}</p>
          : null}
        {phase === 'ready' && presets.length > 0
          ? (
            <>
              {picker(
                'preset',
                t('presetPickPreset'),
                selected === undefined ? t('presetEmpty') : presetLabel(selected),
                presets.map(preset => ({ id: preset.id, label: presetLabel(preset) })),
                (id) => {
                  setPresetId(id)
                  setConfirming(null)
                  setDiffOpen(false)
                },
              )}
              {templates.length > 0
                ? picker(
                  'template',
                  t('presetPickTemplate'),
                  selectedTemplate === undefined ? t('presetEmpty') : presetLabel(selectedTemplate),
                  templates.map(template => ({ id: template.id, label: presetLabel(template) })),
                  (id) => {
                    setTemplateId(id)
                    setTemplatePinned(true)
                    setDiffOpen(false)
                  },
                )
                : null}
              <div className="tpp-status">
                <span className="tpp-indicator" data-tone={toolDot.tone}>
                  <span className="tp-dot" data-tone={toolDot.tone} aria-hidden="true" />
                  {toolDot.label}
                </span>
                <span className="tpp-indicator" data-tone={compareDot.tone}>
                  <span className="tp-dot" data-tone={compareDot.tone} aria-hidden="true" />
                  {compareDot.label}
                </span>
                {canDiff
                  ? (
                    <button
                      type="button"
                      className="tp-reset tpp-diffButton"
                      onClick={() => { setConfirming(null); setDiffOpen(true) }}
                    >
                      {t('presetDiffOpen')}
                    </button>
                  )
                  : null}
              </div>
              {selected !== undefined ? detail(selected) : null}
              {legacyRoot !== undefined
                ? <p className="tpp-state">{t('presetNoteLegacy').replace('{path}', legacyRoot)}</p>
                : null}
            </>
          )
          : null}
      </div>
      <Modal
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        className="tpp-diffDialog"
        title={t('presetDiffTitle')}
        closeLabel={t('presetDiffClose')}
        description={t('presetDiffHint')}
        contentClassName="tpp-diffBody"
      >
        {diffRows.length === 0
          ? <p className="tpp-state">{t('presetDiffEmpty')}</p>
          : (
            <table className="tpp-diffTable">
              <thead>
                <tr>
                  <th>{t('presetDiffColumnPath')}</th>
                  <th>{t('presetDiffColumnYours')}</th>
                  <th>{t('presetDiffColumnTemplate')}</th>
                </tr>
              </thead>
              <tbody>
                {diffRows.map((row, index) => (
                  <tr key={`${row.path}-${index}`}>
                    <td className="tpp-diffPath">{row.path}</td>
                    <td>{row.yours}</td>
                    <td>{row.template}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </Modal>
    </section>
  )
}
