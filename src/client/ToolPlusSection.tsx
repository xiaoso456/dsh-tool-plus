/**
 * Tool Plus settings — one page shown in two places: the Settings panel
 * (`settings.section`, nav id `tool-plus`) and the 设置 tab of this plugin's
 * page in the plugin manager (`plugins.bundle.config`). The page renders one
 * tab per tool or family of tools (Bash / Read / Write & Edit / Search / …) plus a leading 全局 / Global tab — the plugin-level
 * container, holding 对话卡片 (the plugin-wide browser-card switch), the state
 * of the native packages (`NativeStatusPanel`) and the presets
 * (`PresetPanel`); switching a tab shows that tool's configurable fields,
 * while tools without global settings show a placeholder. The
 * shared staged form over the `tool-plus` namespace lives at the page level,
 * so drafts survive switching without keeping hidden panels mounted — the
 * same flat schema the Bash card edits, from the same single-source field
 * table. The page's unsaved draft is also parked in sessionStorage, so hopping
 * to another settings section and back restores it while the document baseline
 * stands.
 *
 * `action`-kind fields (e.g. 探测浏览器) are not part of the staged form:
 * they run a host RPC endpoint over the official Connection channel
 * (`/tool-plus`), with per-field running/result state kept at the page level.
 *
 * Tab chrome mirrors the official Plugins settings section
 * (ui-settings-plugins): `role="tablist"` + tab/panel roles, aria wiring,
 * and arrow/Home/End keyboard roaming.
 *
 * In the Settings panel the page is pinned to the host pane: the heading, intro
 * and tablist stay put, the save bar sits at the bottom, and the tab panel is
 * the only scroller — so the scrollbar spans just the band between them. On the
 * plugin page it flows: it is as tall as its content, the host page scrolls,
 * and the save bar sticks to the bottom while the settings are in view. The
 * host already draws the plugin's name and description there.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
// Type-only: the `plugins.bundle.config` slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { IconWarningOutlineRegular, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { defaultDescriptionPrompt, descriptionPromptIn, type InterfaceLanguage } from '../config/bash-description-prompt.ts'
import {
  BASH_SUBTABS,
  bashSubtabOf,
  isFieldShown,
  toolPlusField,
  TOOL_PLUS_FIELDS,
  TOOL_PLUS_GROUP_LABELS,
  FOLDED_GROUPS,
  TOOL_PLUS_TABS,
  type BashSubtab,
  type ToolPlusField,
  type ToolPlusTab,
} from '../config/fields.ts'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { RM_SAFE_STATUS_ENDPOINT, type RmSafeStatusValue } from '../rpc/runtime-status.ts'
import { actionResult, type ActionResult } from './action-result.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import { CompactionPresetNote, ModelRow } from './CompactionPanel.tsx'
import { useToolForm, type ToolForm, type ToolSettingsValue } from './forms.ts'
import { ControlButton, ERROR_TEXT } from './controls.tsx'
import { prefersReducedMotion, useStylesheet } from './dom.ts'
import { RowSlot, SettingsGroup } from './group.tsx'
import { useRowStyles, NumberRow, OrderRow, RowText, SelectRow, ToggleRow, ActionRow, type FieldControl } from './rows.tsx'
import { TextRow } from './TextRow.tsx'
import { rmSafeStatusText } from './rm-safe-status-text.ts'
import { NativeStatusPanel } from './NativeStatusPanel.tsx'
import { useNativeStatus, type NativeStatus } from './use-native-status.ts'
import { OfficialToolsGroup } from './OfficialToolsGroup.tsx'
import { PresetPanel } from './PresetPanel.tsx'
import { presetFailureText } from './preset-panel.ts'
import { useOfficialTools } from './use-official-tools.ts'
import { usePresets, type PresetsForm } from './use-presets.ts'
import { useSingleFlight } from './use-single-flight.ts'
import type { OfficialToolsValue } from '../rpc/official-tools.ts'
import { BashInitRow } from './BashInitRow.tsx'
import { CommandPanel } from './CommandPanel.tsx'
import type { BashPlusLocaleKey } from './locales.ts'

/** Registration-side face: the `tool-plus` entry's shared configuration form. */
export interface ToolPlusSettingsInjected {
  form: ConfigForm<ToolSettingsValue>
  /** The language the interface is in now. */
  language: () => InterfaceLanguage
}

/** What both registrations hand the page. */
type SharedProps = PropsLocale<'tool-plus'> & InjectFace<ToolPlusSettingsInjected>

/** `pinned` fills the host pane and scrolls inside; `flow` grows with its content in a page that scrolls. */
type PageLayout = 'pinned' | 'flow'

/** How long a tab change moves: the underline and what comes in below it. */
const TAB_MOTION_MS = 240

/** How far from its place the new panel starts, on the side of the tab it belongs to. */
const ENTER_OFFSET_PX = 16

/**
 * Page CSS.
 *
 * Design language: the host's own settings sections (18/500 heading, 13/500
 * group titles, 12px intro, its card fill) on its `--dsw-alias-*` tokens, so
 * both themes adapt by themselves, but set tighter because this page has many
 * rows. Controls come from `controls.tsx`. Tab chrome is the official
 * underline tablist (like the Plugins section), upgraded with a single
 * sliding brand-blue underline. No backdrop-filter anywhere — solid token colors only.
 * All motion is transform/opacity only (GPU-composited): the underline
 * FLIP is driven from JS, entrance stagger and panel fades are CSS
 * keyframes. Everything shuts off under prefers-reduced-motion (CSS here, matchMedia for the
 * JS-driven underline).
 */
const CSS = `
.tps-section{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;--tps-gutter:10px}
.tps-heading{margin:0;font-size:18px;font-weight:500;line-height:24px;color:var(--dsw-alias-label-primary);animation:tps-rise .38s cubic-bezier(.22,1,.36,1) both}
.tps-intro{margin:-6px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-width:64ch;animation:tps-rise .38s cubic-bezier(.22,1,.36,1) .05s both}
/* The strip scrolls when the window is too narrow for it. Its line is an inset
   shadow because a scroller clips the underline that sits on a real border. */
.tps-tabs{position:relative;display:flex;flex:none;align-items:flex-end;gap:22px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;box-shadow:inset 0 -1px var(--dsw-alias-border-l2);margin:0 var(--tps-gutter) 0 0;animation:tps-rise .38s cubic-bezier(.22,1,.36,1) .1s both}
.tps-tabs::-webkit-scrollbar{display:none}
.tps-tab{position:relative;appearance:none;border:none;background:none;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);padding:4px 1px 8px;cursor:pointer;white-space:nowrap;transition:transform .1s ease}
.tps-tab:hover:not([data-active="true"]){color:var(--dsw-alias-label-primary)}
.tps-tab[data-active="true"]{color:var(--dsw-alias-label-primary)}
.tps-tab:active:not(:disabled){transform:scale(.97)}
.tps-tab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px;border-radius:2px}
.tps-tabIndicator{position:absolute;bottom:0;left:0;height:2px;border-radius:2px 2px 0 0;background:var(--dsw-alias-state-business-primary);pointer-events:none;transform-origin:left center}
.tps-panel{position:relative;flex:1 1 auto;min-width:0;min-height:0;overflow:hidden auto;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin}
/* What a tab brings in follows the underline: same side, same time, same curve.
   It moves inside the scroller, so the scrollbar stands still. The old panel is
   gone at once: cards let what is behind them through, and two of them fading
   into each other show as a double image. */
.tps-panelBody{display:flex;flex-direction:column;gap:12px;min-width:0;animation:tps-enter ${TAB_MOTION_MS}ms cubic-bezier(.22,1,.36,1)}
.tps-panel::-webkit-scrollbar{width:10px}
.tps-panel::-webkit-scrollbar-track{background:transparent}
.tps-panel::-webkit-scrollbar-thumb{border:3px solid transparent;border-radius:999px;background-color:color-mix(in srgb, var(--dsw-alias-label-tertiary) 45%, transparent);background-clip:content-box}
.tps-panel::-webkit-scrollbar-thumb:hover{background-color:color-mix(in srgb, var(--dsw-alias-label-tertiary) 75%, transparent)}
.tps-subpanel{display:flex;flex-direction:column;gap:12px;min-width:0}
.tps-empty{padding:24px 16px;display:flex;flex-direction:column;align-items:center;text-align:center;gap:4px}
.tps-emptyTitle{margin:0;font-size:14px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.tps-emptyHint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tps-readOnly{margin:0;padding:8px 12px;border-radius:10px;background:var(--dsw-alias-bg-module-platform);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tps-footer{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:10px 0 4px;margin-right:var(--tps-gutter);border-top:1px solid var(--dsw-alias-border-l2)}
.tps-failed{flex:1;min-width:0;margin:0;font-size:12px;line-height:1.5;color:${ERROR_TEXT}}
.tps-applies{flex:1;min-width:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.tps-pageNote{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
/* 二级页签：和主页签同一套下划线语言，靠字号小一号、位置低一层表明层级。
   胶囊版的问题是三条 1px 边框在暗色下发灰、选中只换底色没有位置感。 */
.tps-subtabs{position:relative;display:flex;flex:none;gap:22px;flex-wrap:wrap;margin:-2px var(--tps-gutter) 0 0;animation:tps-fade ${TAB_MOTION_MS}ms cubic-bezier(.22,1,.36,1)}
.tps-subtab{appearance:none;border:0;background:none;padding:0 0 5px;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.tps-subtab:hover:not([aria-selected="true"]){color:var(--dsw-alias-label-primary)}
.tps-subtab[aria-selected="true"]{color:var(--dsw-alias-label-primary);font-weight:500}
.tps-subtab:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:3px;border-radius:3px}
.tps-subtabIndicator{position:absolute;bottom:0;left:0;height:2px;border-radius:2px;background:var(--dsw-alias-state-business-primary);pointer-events:none;transform-origin:left center}
.tps-section[data-layout="flow"]{--tps-gutter:0px}
/* Clipped sideways only: the new panel slides in from the side. */
.tps-section[data-layout="flow"] .tps-panel{flex:none;overflow:clip visible;scrollbar-gutter:auto}
.tps-section[data-layout="flow"] .tps-footer{position:sticky;bottom:0;z-index:1;padding-bottom:10px;background:var(--dsw-alias-bg-base)}
.tps-skeleton{display:flex;flex:1 1 auto;flex-direction:column;gap:12px;min-height:0}
.tps-skeletonLabel{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tps-skeletonCard{flex:none;height:96px;border-radius:12px;background:var(--dsw-alias-bg-skeleton);animation:tps-breathe 1.4s ease-in-out infinite}
.tps-skeletonCard[data-tall="true"]{height:168px}
/* Reserved for the widest label ("Save" vs "Saving…"), so the button pair
   does not shift left while a save is running. */
.tps-footer .tps-save{min-width:84px}
@keyframes tps-rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
/* Not from zero: with the old panel gone at once, a blank frame would blink. */
@keyframes tps-enter{from{opacity:.4;transform:translateX(var(--tps-enter-from,0))}}
@keyframes tps-fade{from{opacity:0}}
@keyframes tps-breathe{0%,100%{opacity:.55}50%{opacity:1}}
@media (prefers-reduced-motion: reduce){
  .tps-heading,.tps-intro,.tps-tabs,.tps-subtabs,.tps-skeletonCard,.tps-panelBody{animation:none}
  .tps-tab{transition:none}
}
`

/** Tool tabs with their owned fields, derived from the single-source table. */
const TOOL_TABS = TOOL_PLUS_TABS

/** All fields the page edits (one shared form). */
const ALL_FIELDS = TOOL_PLUS_FIELDS

/** Floor for the pinned page height, so an unusually short pane never collapses the panel. */
const MIN_PAGE_HEIGHT = 240

/** sessionStorage slots for what is unsaved on the page: the settings, and the preset switches. */
const DRAFT_KEY = 'dsh-tool-plus:settings-draft'
const PRESET_DRAFT_KEY = 'dsh-tool-plus:preset-draft'

/**
 * 一条 2px 下划线跟着选中的页签滑动。
 *
 * 只动 transform（translateX + scaleX），全程在合成层；位置没变时连样式都不碰
 * （ResizeObserver 会对已对齐的几何反复通知，碰一下就会打断在途的 FLIP）。减弱
 * 动效下直接落位。
 *
 * @param activeKey - 选中页签的 key，对应容器里的 `data-tps-tab`。
 */
function useSlidingUnderline(activeKey: string | undefined): {
  containerRef: RefObject<HTMLDivElement | null>
  indicatorRef: RefObject<HTMLSpanElement | null>
} {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const indicatorRef = useRef<HTMLSpanElement | null>(null)
  const committed = useRef<{ left: number; width: number } | null>(null)

  const commit = useCallback((animate: boolean) => {
    const container = containerRef.current
    const indicator = indicatorRef.current
    if (container === null || indicator === null || activeKey === undefined) return
    const target = container.querySelector<HTMLElement>(`[data-tps-tab="${activeKey}"]`)
    if (target === null) return
    const left = target.offsetLeft
    const width = target.offsetWidth
    // In a strip that scrolls, bring the selected tab just into view.
    container.scrollLeft = Math.min(left, Math.max(container.scrollLeft, left + width - container.clientWidth))
    const previous = committed.current
    committed.current = { left, width }
    if (previous !== null && previous.left === left && previous.width === width) return
    const place = (): void => {
      indicator.style.willChange = ''
      indicator.style.transition = 'none'
      indicator.style.width = `${width}px`
      indicator.style.transform = `translateX(${left}px)`
    }
    if (!animate || prefersReducedMotion() || previous === null || previous.width === 0) {
      place()
      return
    }
    indicator.style.willChange = 'transform'
    indicator.style.transition = 'none'
    indicator.style.width = `${width}px`
    indicator.style.transform = `translateX(${previous.left}px) scaleX(${previous.width / width})`
    // 先让反算出来的那一帧落地，再放开过渡。
    void indicator.offsetWidth
    indicator.style.transition = `transform ${TAB_MOTION_MS}ms cubic-bezier(.22,1,.36,1)`
    indicator.style.transform = `translateX(${left}px) scaleX(1)`
    indicator.addEventListener('transitionend', function settle() {
      indicator.removeEventListener('transitionend', settle)
      indicator.style.willChange = ''
    })
  }, [activeKey])

  useLayoutEffect(() => { commit(true) }, [commit])

  // 只在挂载时观察一次：容器里的页签是静态列表，重建观察者会在 FLIP 中途收到
  // 初始通知，把下划线钉在起点。
  const commitRef = useRef(commit)
  commitRef.current = commit
  useEffect(() => {
    const container = containerRef.current
    if (container === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => commitRef.current(false))
    observer.observe(container)
    for (const node of Array.from(container.querySelectorAll('[data-tps-tab]'))) observer.observe(node)
    return () => { observer.disconnect() }
  }, [])

  return { containerRef, indicatorRef }
}

/**
 * Nearest ancestor that scrolls vertically — the host settings pane hosting
 * this section. The pane is app chrome with no stable class, so it is found by
 * walking up from the section root.
 */
function scrollPaneOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (/(auto|scroll|overlay)/.test(getComputedStyle(node).overflowY)) return node
  }
  return null
}

/** Current effective value of a control, staged or resolved. */
function controlValue(form: ToolForm, field: string): boolean | string | readonly string[] | undefined {
  const control = form.controls.get(field)
  return control === undefined || control.kind === 'number' ? undefined : control.kind === 'boolean' ? control.checked : control.value
}

/** Whether a field should render, given the form's current control values. */
const isFieldVisible = (field: ToolPlusField, form: ToolForm): boolean => isFieldShown(field, name => controlValue(form, name))

/** The row for one control. */
function FieldRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: FieldControl
  form: ToolForm
  language: InterfaceLanguage
  disabled: boolean
  openSelect: string | null
  onOpenChange: (field: string | null) => void
  onNotice: (text: string, ok: boolean) => void
}): ReactNode {
  const { t, control, form, language, disabled, openSelect, onOpenChange, onNotice } = props
  const shared = { t, disabled, onEdit: form.edit, onReset: form.resetField }
  switch (control.kind) {
    case 'number': return <NumberRow {...shared} control={control} />
    case 'boolean': return <ToggleRow {...shared} control={control} onToggle={form.edit} />
    case 'order': return <OrderRow {...shared} control={control} />
    // A whole card, see `OfficialToolsGroup`.
    case 'tools': return null
    case 'model': return <ModelRow {...shared} control={control} open={openSelect === control.field} onOpenChange={onOpenChange} />
    // The one text there is: the prompt for command descriptions.
    case 'text': {
      const localized = descriptionPromptIn(language)
      return (
        <TextRow
          {...shared}
          control={control}
          defaultText={defaultDescriptionPrompt(controlValue(form, 'bashDescriptionRequired') === true)}
          templates={localized === undefined ? [] : [{ label: localized.language, text: localized.text }]}
          onCommit={form.commit}
          onSaved={() => onNotice(t('saved'), true)}
        />
      )
    }
    case 'select': return (
      <SelectRow
        {...shared}
        control={control}
        items={control.options.map(option => ({ value: option.value, label: t(option.labelKey) }))}
        open={openSelect === control.field}
        onOpenChange={onOpenChange}
      />
    )
  }
}

/**
 * Render one tool tab's panel content: fields in table order (master
 * switches first, per their declaration order), grouped under their group
 * heading, or the no-config placeholder for tools without global settings.
 * A field whose visibility condition is unmet stays mounted but collapsed, so
 * showing or hiding it eases the card to its new height. `action` fields
 * render their own button row (host RPC via the caller's `run`). The 全局 tab
 * appends the presets after the field groups, with the switches for the
 * official tools in them right below our own.
 */
function ToolTabPanel(props: {
  tab: ToolPlusTab
  /** Page-chrome id prefix, so tab and panel ids stay paired across remounts. */
  tabsId: string
  t: (key: BashPlusLocaleKey) => string
  form: ToolForm
  language: InterfaceLanguage
  presets: PresetsForm
  officialTools: readonly OfficialToolsValue[] | undefined
  nativeStatus: NativeStatus
  writable: boolean
  openSelect: string | null
  onOpenChange: (field: string | null) => void
  actionState: Record<string, 'idle' | 'running' | 'done'>
  actionResults: Record<string, ActionResult | null>
  runAction: (field: ToolPlusField) => void
  bashSubtab: BashSubtab
  onOpenCommands: () => void
  onNotice: (text: string, ok: boolean) => void
}): ReactNode {
  const { tab, tabsId, t, form, language, presets, officialTools, nativeStatus, writable, openSelect, onOpenChange, actionState, actionResults, runAction, bashSubtab, onOpenCommands, onNotice } = props
  // Controls stay put but stop accepting input while a save is in flight: an
  // edit made mid-save would otherwise race the write it is not part of.
  const disabled = !writable || form.shell.saving || presets.busy
  const commandsView = tab.id === 'bash' && bashSubtab === 'commands'
  const initScriptOn = controlValue(form, 'bashInitEnabled') === true
  const [initScriptProblem, setInitScriptProblem] = useState(false)
  if (tab.fields.length === 0) {
    return (
      <div className="tps-empty">
        <p className="tps-emptyTitle">{t('noConfigTitle')}</p>
        <p className="tps-emptyHint">{t('noConfigHint')}</p>
      </div>
    )
  }
  const owned = new Set(tab.fields)
  // Every field this sub-page owns — hidden conditional ones included, because
  // they render collapsed rather than disappear.
  const candidates = TOOL_PLUS_FIELDS.filter(
    // The switches for the official tools have a card of their own, with rows the host names.
    field => owned.has(field.name) && field.kind !== 'tools'
      && (tab.id !== 'bash' || bashSubtabOf(field) === bashSubtab),
  )

  // Group fields by their group id, preserving table order inside each group —
  // master toggles (e.g. readSummarizeEnabled) render above the options they
  // gate even though controls are stored by kind.
  const groups: { group: string; fields: ToolPlusField[] }[] = []
  for (const field of candidates) {
    const group = groups.find(g => g.group === field.group)
    if (group !== undefined) group.fields.push(field)
    else groups.push({ group: field.group, fields: [field] })
  }

  // The last row that is actually showing in each group owns the absence of a
  // trailing separator; collapsed slots are zero-height and draw nothing.
  const lastOpenOf = (fields: readonly ToolPlusField[]): string | undefined => {
    let last: string | undefined
    for (const field of fields) {
      if (isFieldVisible(field, form)) last = field.name
    }
    return last
  }

  const officialToolsControl = form.controls.get('officialToolsOff')
  const content = (
    <>
      {tab.id === 'compaction' && controlValue(form, 'compactionEnabled') === true ? <CompactionPresetNote t={t} presets={presets.list?.presets ?? []} /> : null}
      {commandsView ? (
        <>
          {/* 命令页不写这套设置表单：先说明保存条为什么在这里无事可做，
              以及命令的改动写到哪里去。说明放页面里而不是保存条里，避免
              两种文案换行高度不同让底栏跳。 */}
          <p className="tps-pageNote">{t('commandsPageNote')}</p>
          <SettingsGroup id="commands" title={t('cmdTitle')}>
            <div className="tp-actionField">
              <div className="tp-actionHead">
                <RowText hint={t('cmdIntro')}><span className="tp-rowTitle">{t('cmdPanelTitle')}</span></RowText>
                <ControlButton disabled={!writable} onClick={onOpenCommands}>{t('cmdOpenPanel')}</ControlButton>
              </div>
            </div>
          </SettingsGroup>
        </>
      ) : groups.map((group) => {
        const lastOpen = lastOpenOf(group.fields)
        if (lastOpen === undefined) return null
        const controls = group.fields.flatMap(field => isFieldVisible(field, form) ? form.controls.get(field.name) ?? [] : [])
        const changed = controls.filter(control => control.overridden).length
        return (
          <SettingsGroup
            key={group.group}
            id={group.group}
            title={t(TOOL_PLUS_GROUP_LABELS[group.group] ?? 'title')}
            startsFolded={FOLDED_GROUPS.has(group.group)}
            // A value that keeps the page from being saved, or an init script that does not work.
            attention={controls.some(control => control.kind === 'number' && control.invalid)
              || (initScriptOn && initScriptProblem && group.fields.some(field => field.name === 'bashInitEnabled'))}
            note={changed === 0 ? undefined : t('groupChanged').replace('{count}', String(changed))}
          >
            {group.fields.map(field => {
              // Action fields are not part of the staged form: render the
              // button row directly (host RPC via the section-level runAction).
              if (field.kind === 'action') {
                return (
                  <RowSlot key={field.name} open={isFieldVisible(field, form)} last={lastOpen === field.name}>
                    <ActionRow
                      t={t}
                      control={{ field: field.name, labelKey: field.labelKey, hintKey: field.hintKey, about: field.about, actionKey: field.actionKey ?? '' }}
                      disabled={disabled}
                      running={actionState[field.name] === 'running'}
                      result={actionResults[field.name] ?? null}
                      onRun={(_actionKey) => runAction(field)}
                    />
                  </RowSlot>
                )
              }
              const control = form.controls.get(field.name)
              if (control === undefined) return null
              return (
                <Fragment key={field.name}>
                  <RowSlot open={isFieldVisible(field, form)} last={lastOpen === field.name}>
                    <FieldRow t={t} control={control} form={form} language={language} disabled={disabled} openSelect={openSelect} onOpenChange={onOpenChange} onNotice={onNotice} />
                  </RowSlot>
                  {/* The script itself is a file, not a setting. */}
                  {field.name === 'bashInitEnabled' ? <RowSlot open={initScriptOn} last={false}><BashInitRow t={t} onProblem={setInitScriptProblem} /></RowSlot> : null}
                </Fragment>
              )
            })}
          </SettingsGroup>
        )
      })}
      {tab.id === 'web' ? <NativeStatusPanel t={t} status={nativeStatus} onNotice={onNotice} /> : null}
      {/* 预设没有设置键，不在字段表里；它的开关由页面级的 usePresets 暂存，和表单一起保存。 */}
      {tab.id === 'web' ? <PresetPanel t={t} form={presets} disabled={disabled} onNotice={onNotice}>
        {officialToolsControl?.kind === 'tools' ? <OfficialToolsGroup t={t} list={officialTools} control={officialToolsControl} disabled={disabled} onEdit={form.edit} /> : null}
      </PresetPanel> : null}
    </>
  )

  return (
    <>
      {tab.id === 'bash'
        ? (
          <div
            className="tps-subpanel"
            id={`${tabsId}-subpanel`}
            role="tabpanel"
            aria-labelledby={`${tabsId}-subtab-${bashSubtab}`}
          >
            {content}
          </div>
        )
        : content}
    </>
  )
}

/**
 * Bash 子页签（行为 / 输出 / 命令）。
 *
 * 它是**页面家具**，不是面板内容：挂在下划线主页签正下方，跟着页面固定，滚动的
 * 只有下面的 `.tps-panel`。以前它渲染在面板里，滚一下就跟着走了。
 */
function BashSubtabs(props: {
  tabsId: string
  t: (key: BashPlusLocaleKey) => string
  value: BashSubtab
  onChange: (next: BashSubtab) => void
}): ReactNode {
  const { tabsId, t, value, onChange } = props
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const { containerRef, indicatorRef } = useSlidingUnderline(value)
  return (
    <div ref={containerRef} className="tps-subtabs" role="tablist" aria-label={t('tabBash')}>
      <span ref={indicatorRef} className="tps-subtabIndicator" aria-hidden="true" />
      {BASH_SUBTABS.map((sub, index) => {
        const selected = value === sub.id
        return (
          <button
            key={sub.id}
            ref={(element) => { refs.current[index] = element }}
            id={`${tabsId}-subtab-${sub.id}`}
            type="button"
            role="tab"
            className="tps-subtab"
            data-tps-tab={sub.id}
            aria-selected={selected}
            aria-controls={selected ? `${tabsId}-subpanel` : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(sub.id)}
            onKeyDown={(event) => {
              let nextIndex: number
              switch (event.key) {
                case 'ArrowRight': nextIndex = (index + 1) % BASH_SUBTABS.length; break
                case 'ArrowLeft': nextIndex = (index - 1 + BASH_SUBTABS.length) % BASH_SUBTABS.length; break
                case 'Home': nextIndex = 0; break
                case 'End': nextIndex = BASH_SUBTABS.length - 1; break
                default: return
              }
              event.preventDefault()
              const next = BASH_SUBTABS[nextIndex] as { id: BashSubtab; labelKey: BashPlusLocaleKey }
              onChange(next.id)
              refs.current[nextIndex]?.focus()
            }}
          >
            {t(sub.labelKey)}
          </button>
        )
      })}
    </div>
  )
}

/** On which side of `from` the tab `to` stands: 1 right, -1 left. */
function sideOf(tabs: readonly { id: string }[], from: string | undefined, to: string): number {
  return Math.sign(tabs.findIndex(({ id }) => id === to) - tabs.findIndex(({ id }) => id === from))
}

/**
 * One tool tab's scrolling panel.
 *
 * Keyed by view, so a switch replaces it and what comes in is animated.
 * `scrollMemory` restores the scroll offset when the view comes back.
 */
function ToolPanel(props: {
  /** The tab, or the sub-tab where it has some. */
  view: string
  tab: ToolPlusTab
  tabsId: string
  t: (key: BashPlusLocaleKey) => string
  form: ToolForm
  language: InterfaceLanguage
  presets: PresetsForm
  officialTools: readonly OfficialToolsValue[] | undefined
  nativeStatus: NativeStatus
  writable: boolean
  openSelect: string | null
  onOpenChange: (field: string | null) => void
  actionState: Record<string, 'idle' | 'running' | 'done'>
  actionResults: Record<string, ActionResult | null>
  runAction: (field: ToolPlusField) => void
  bashSubtab: BashSubtab
  onOpenCommands: () => void
  onNotice: (text: string, ok: boolean) => void
  scrollMemory: { current: Record<string, number> }
}): ReactNode {
  const { view, tab, tabsId, scrollMemory, ...rest } = props
  const panelRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const element = panelRef.current
    if (element === null) return
    element.scrollTop = scrollMemory.current[view] ?? 0
  }, [view, scrollMemory])
  return (
    <div
      ref={panelRef}
      id={`${tabsId}-panel-${tab.id}`}
      className="tps-panel"
      role="tabpanel"
      aria-labelledby={`${tabsId}-tab-${tab.id}`}
      onScroll={(event) => { scrollMemory.current[view] = event.currentTarget.scrollTop }}
    >
      <div className="tps-panelBody">
        {!rest.writable ? <p className="tps-readOnly" role="status">{rest.t('readOnly')}</p> : null}
        <ToolTabPanel tab={tab} tabsId={tabsId} {...rest} />
      </div>
    </div>
  )
}

/** The page in the Settings panel. */
export function ToolPlusSection({ t, form, language }: PropsRuntime<'settings.section'> & SharedProps): ReactNode {
  return <ToolPlusSettings t={t} form={form} language={language} layout="pinned" />
}

/** The page in the 设置 tab of this plugin's page in the plugin manager. */
export function ToolPlusBundleConfig({ t, form, language }: PropsRuntime<'plugins.bundle.config'> & SharedProps): ReactNode {
  return <ToolPlusSettings t={t} form={form} language={language} layout="flow" />
}

/** Render the settings page. */
function ToolPlusSettings(props: Pick<SharedProps, 't' | 'form' | 'language'> & { layout: PageLayout }): ReactNode {
  const { t, form: configForm, language, layout } = props
  const form = useToolForm(configForm, ALL_FIELDS, DRAFT_KEY)
  const presets = usePresets(PRESET_DRAFT_KEY)
  const officialTools = useOfficialTools()
  const nativeStatus = useNativeStatus()
  const sectionRef = useRef<HTMLDivElement | null>(null)
  const tabsId = useRef(`tps-${Math.random().toString(36).slice(2, 8)}`)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [activeId, setActiveId] = useState<string | undefined>()
  const [openSelect, setOpenSelect] = useState<string | null>(null)
  // Per-tab scroll offsets: panels are unmounted on a tab switch, so the
  // position has to live outside them to come back where the user left it.
  const panelScroll = useRef<Record<string, number>>({})
  // Action controls (`kind: 'action'`) run host RPC endpoints; their state is
  // per-field here at the section level so drafts and panel switches survive.
  const [actionState, setActionState] = useState<Record<string, 'idle' | 'running' | 'done'>>({})
  const [actionResults, setActionResults] = useState<Record<string, ActionResult | null>>({})
  // One transient banner for save results and dropped drafts (the host Toast
  // handles its own lifetime); `seq` remounts it so the same text can re-show.
  const [toast, setToast] = useState<{ text: string; ok: boolean; seq: number } | null>(null)
  const toastSeq = useRef(0)
  const showToast = useCallback((text: string, ok: boolean) => {
    toastSeq.current += 1
    setToast({ text, ok, seq: toastSeq.current })
  }, [])
  // 命令面板体量大，放进独立弹窗（设置面板只有 760px 宽）。
  const [commandDialogOpen, setCommandDialogOpen] = useState(false)
  // Bash 子页：行为 / 输出 / 命令。命令页是独立面板，不参与暂存表单。
  const [bashSubtab, setBashSubtab] = useState<BashSubtab>('behavior')
  // Which side the panel comes in from: 1 right, -1 left, 0 before the first switch.
  const [enterSide, setEnterSide] = useState(0)

  // Presets first: saving the settings reloads the plugin, and its endpoints with it.
  const write = useSingleFlight(async () => ({ failed: await presets.save(), saved: await form.save() }))

  // Announce the outcome. When the rmSafe switch actually changed and is now
  // on, the banner reports the injection check instead (query = ensure +
  // verify); turning it off, a failed save, or an unchanged save stays quiet.
  const handleSave = useCallback(async () => {
    const presetsMoved = presets.dirty
    const before = Boolean(configForm.getSnapshot().value?.rmSafe ?? true)
    const outcome = await write.run()
    if (outcome === undefined) return
    const { failed, saved } = outcome
    if (failed.length > 0) {
      showToast(failed.map(({ preset, reason }) => presetFailureText(t, preset, reason)).join('\n'), false)
      return
    }
    if (!saved) return
    const after = Boolean(configForm.getSnapshot().value?.rmSafe ?? true)
    if (before !== after && after) {
      try {
        const rpc = createWebConnectionRpc()
        const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, RM_SAFE_STATUS_ENDPOINT, {})
        if (result.ok) {
          const value = result.value as RmSafeStatusValue
          if (value.status !== 'disabled') {
            showToast(rmSafeStatusText(t, value), value.status === 'injected')
            return
          }
        }
      } catch {
        // RPC unavailable (non-web deployment): fall through to the save notice.
      }
    }
    showToast(t(presetsMoved ? 'presetSaved' : 'saved'), true)
  }, [configForm, write.run, presets.dirty, t, showToast])

  // A draft parked against an older document cannot be replayed safely; say so
  // once instead of restoring text that would overwrite newer values.
  const announcedDrop = useRef(false)
  useEffect(() => {
    if (!form.draftDropped || announcedDrop.current) return
    announcedDrop.current = true
    showToast(t('draftDropped'), false)
  }, [form.draftDropped, t, showToast])

  const runAction = useCallback((field: ToolPlusField) => {
    const actionKey = field.actionKey
    if (!actionKey) return
    setActionState(prev => ({ ...prev, [field.name]: 'running' }))
    void (async () => {
      try {
        const rpc = createWebConnectionRpc()
        const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, actionKey, {})
        if (!result.ok) {
          setActionResults(prev => ({ ...prev, [field.name]: { tone: 'error', text: result.error.message } }))
        } else {
          const shown = actionResult(t, actionKey, result.value)
          setActionResults(prev => ({ ...prev, [field.name]: shown }))
        }
      } catch {
        setActionResults(prev => ({ ...prev, [field.name]: { tone: 'error', text: t('actionUnavailable') } }))
      } finally {
        setActionState(prev => ({ ...prev, [field.name]: 'done' }))
      }
    })()
  }, [t])

  useRowStyles()
  useStylesheet('tool-plus-section', CSS)

  const active = TOOL_TABS.find(row => row.id === activeId)?.id ?? TOOL_TABS[0]?.id

  // 下划线跟着选中的工具页签滑动（实现见 useSlidingUnderline）。
  const { containerRef: tabsRef, indicatorRef } = useSlidingUnderline(active)

  // Pinned page: the heading/intro/tablist block and the save bar stay put and
  // the tab panel owns the scrollbar, so the scrollbar spans exactly the band
  // under the tab underline down to the save divider. The section height is
  // measured off the host pane's content box instead of written as
  // `height: 100%` — a percentage there computes to `auto` whenever the pane
  // sizes itself with `max-height` (as a settings dialog usually does).
  useLayoutEffect(() => {
    const root = sectionRef.current
    if (layout !== 'pinned' || root === null || typeof ResizeObserver === 'undefined') return
    const pane = scrollPaneOf(root)
    if (pane === null) return
    let frame = 0
    const measure = (): void => {
      frame = 0
      const style = getComputedStyle(pane)
      const paddingTop = parseFloat(style.paddingTop) || 0
      const contentHeight = pane.clientHeight - paddingTop - (parseFloat(style.paddingBottom) || 0)
      // Section top relative to the pane's content box, scroll-position free.
      const offset = root.getBoundingClientRect().top - pane.getBoundingClientRect().top
        - (parseFloat(style.borderTopWidth) || 0) - paddingTop + pane.scrollTop
      const next = `${Math.max(MIN_PAGE_HEIGHT, Math.round(contentHeight - offset))}px`
      if (root.style.height !== next) root.style.height = next
    }
    const schedule = (): void => { if (frame === 0) frame = requestAnimationFrame(measure) }
    measure()
    const observer = new ResizeObserver(schedule)
    observer.observe(pane)
    window.addEventListener('resize', schedule)
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      root.style.height = ''
    }
  }, [form.shell.available, layout])

  // The panel's scrollbar eats into its content box; reserve exactly that much
  // on the chrome that sits outside the scroller (tab strip, save bar), so
  // their right edge lines up with the cards. Measured rather than assumed so
  // overlay scrollbars (which report 0) do not get a phantom gap.
  useLayoutEffect(() => {
    const root = sectionRef.current
    if (layout !== 'pinned' || root === null) return
    const panel = root.querySelector<HTMLElement>('.tps-panel')
    if (panel === null) return
    root.style.setProperty('--tps-gutter', `${Math.max(0, panel.offsetWidth - panel.clientWidth)}px`)
  }, [form.shell.available, active, layout])

  const writable = form.shell.writable
  const dirty = form.shell.dirty || presets.dirty
  const saving = write.running || presets.busy

  const heading = layout === 'pinned'
    ? (
      <>
        <h2 className="tps-heading">{t('pageTitle')}</h2>
        <p className="tps-intro">{t('pageDescription')}</p>
      </>
    )
    : null

  // Loading and unavailable get a real state instead of an empty page: a blank
  // section reads as "nothing to configure", which is not what happened.
  if (form.status !== 'ready') {
    return (
      <div ref={sectionRef} className="tps-section" data-layout={layout}>
        {heading}
        {form.status === 'loading'
          ? (
            <div className="tps-skeleton" role="status" aria-live="polite">
              <p className="tps-skeletonLabel">{t('settingsLoading')}</p>
              <div className="tps-skeletonCard" data-tall="true" />
              <div className="tps-skeletonCard" />
            </div>
          )
          : <div className="tps-empty"><p className="tps-emptyHint">{t('settingsUnavailable')}</p></div>}
      </div>
    )
  }

  const selectTab = (id: string): void => {
    if (id === active) return
    setOpenSelect(null)
    setEnterSide(sideOf(TOOL_TABS, active, id))
    setActiveId(id)
  }
  const selectBashSubtab = (id: BashSubtab): void => {
    if (id === bashSubtab) return
    setEnterSide(sideOf(BASH_SUBTABS, bashSubtab, id))
    setBashSubtab(id)
  }
  const activeTab = TOOL_TABS.find(row => row.id === active)
  const view = active === 'bash' ? `bash-${bashSubtab}` : active

  return (
    <div ref={sectionRef} className="tps-section" data-layout={layout} style={{ '--tps-enter-from': `${enterSide * ENTER_OFFSET_PX}px` } as CSSProperties}>
      {heading}
      <div ref={tabsRef} className="tps-tabs" role="tablist" aria-label={t('pageTitle')}>
        <span ref={indicatorRef} className="tps-tabIndicator" aria-hidden="true" />
        {TOOL_TABS.map((row, index) => {
          const selected = row.id === active
          return (
            <button
              key={row.id}
              ref={(element) => { tabRefs.current[index] = element }}
              id={`${tabsId.current}-tab-${row.id}`}
              type="button"
              role="tab"
              className="tps-tab"
              aria-selected={selected}
              aria-controls={`${tabsId.current}-panel-${row.id}`}
              data-active={selected ? 'true' : undefined}
              data-tps-tab={row.id}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectTab(row.id)}
              onKeyDown={(event) => {
                let nextIndex: number
                switch (event.key) {
                  case 'ArrowRight': nextIndex = (index + 1) % TOOL_TABS.length; break
                  case 'ArrowLeft': nextIndex = (index - 1 + TOOL_TABS.length) % TOOL_TABS.length; break
                  case 'Home': nextIndex = 0; break
                  case 'End': nextIndex = TOOL_TABS.length - 1; break
                  default: return
                }
                event.preventDefault()
                const nextRow = TOOL_TABS[nextIndex] as ToolPlusTab
                const nextTab = tabRefs.current[nextIndex] as HTMLButtonElement
                selectTab(nextRow.id)
                nextTab.focus()
              }}
            >
              {t(row.labelKey)}
            </button>
          )
        })}
      </div>
      {/* 子页签固定在页签条下面，只让面板内容滚动。 */}
      {active === 'bash'
        ? <BashSubtabs tabsId={tabsId.current} t={t} value={bashSubtab} onChange={selectBashSubtab} />
        : null}
      {activeTab !== undefined && view !== undefined
        ? (
          <ToolPanel
            key={view}
            view={view}
            tab={activeTab}
            tabsId={tabsId.current}
            t={t}
            form={form}
            language={language()}
            presets={presets}
            officialTools={officialTools}
            nativeStatus={nativeStatus}
            writable={writable}
            openSelect={openSelect}
            onOpenChange={setOpenSelect}
            actionState={actionState}
            actionResults={actionResults}
            runAction={runAction}
            bashSubtab={bashSubtab}
            onOpenCommands={() => setCommandDialogOpen(true)}
            onNotice={showToast}
            scrollMemory={panelScroll}
          />
        )
        : null}
      {/*
        The save bar is page furniture, not a per-sub-page control: it stays
        mounted on every tab and sub-page (so the panel height never jumps) and
        saves the page-level draft wherever the user is standing. The command
        sub-page has no settings of its own, so it says so instead of vanishing.
      */}
      <div className="tps-footer">
        {form.shell.failed
          ? <p className="tps-failed" role="status">{t('saveFailed')}</p>
          : <span className="tps-applies">{t('appliesTo')}</span>}
        {!form.shell.failed && dirty
          ? <span role="status"><Tag tone="info">{t('unsaved')}</Tag></span>
          : null}
        <ControlButton disabled={!dirty || saving} onClick={() => { form.discard(); presets.discard() }}>{t('discard')}</ControlButton>
        <ControlButton tone="primary" className="tps-save" disabled={!dirty || form.shell.invalid || saving} onClick={() => void handleSave()}>
          {saving && dirty ? t('saving') : t('save')}
        </ControlButton>
      </div>
      {commandDialogOpen
        ? <CommandPanel t={t} writable={writable} onClose={() => setCommandDialogOpen(false)} />
        : null}
      {toast !== null && (
        <Toast
          key={toast.seq}
          text={toast.text}
          tone={toast.ok ? 'success' : undefined}
          icon={toast.ok ? undefined : <IconWarningOutlineRegular />}
          holdMs={4000}
          onDone={() => { setToast(null) }}
        />
      )}
    </div>
  )
}
