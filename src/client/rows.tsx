/**
 * The rows of the settings page: a title and a hint on the left, one control
 * (switch, number, select, ordered list or button) on the right.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useId, useState, type ReactNode } from 'react'
import type { ToolPlusComparison, ToolPlusSelectOption } from '../config/fields.ts'
import type { BashPlusLocaleKey } from './locales.ts'
import { ControlButton, CONTROLS_CSS, ERROR_TEXT, HINT_TEXT } from './controls.tsx'
import { useInputModality, useStylesheet } from './dom.ts'
import { ClippedText, InfoTip, type TipTable } from './tooltip.tsx'
import {
  IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, IconDragHandleOutlineRegular, Menu, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'

/** What every rendered control has. */
interface ControlBase {
  field: string
  labelKey: BashPlusLocaleKey
  hintKey: BashPlusLocaleKey
  /** Optional hover/focus explanation rendered behind an info icon. */
  tipKey?: BashPlusLocaleKey
  overridden: boolean
}

export interface NumberControl extends ControlBase {
  kind: 'number'
  /** Staged text exactly as typed; blank stays blank. */
  text: string
  /** What a blank box falls back to, shown as the placeholder. */
  placeholder: string
  invalid: boolean
}

export interface ToggleControl extends ControlBase {
  kind: 'boolean'
  checked: boolean
}

/** One choice out of a list: the field's own options, or for `model` the host's models. */
export interface SelectControl extends ControlBase {
  kind: 'select' | 'model'
  options: readonly ToolPlusSelectOption[]
  value: string
}

/** Several choices whose order matters. */
export interface OrderControl extends ControlBase {
  kind: 'order'
  options: readonly ToolPlusSelectOption[]
  /** The options that are switched on, in order. */
  value: readonly string[]
  comparison?: ToolPlusComparison
}

/** The control of one settings field. */
export type FieldControl = NumberControl | ToggleControl | SelectControl | OrderControl

/** One rendered action control (button that calls a host RPC endpoint). */
export interface ActionControl {
  field: string
  labelKey: BashPlusLocaleKey
  hintKey: BashPlusLocaleKey
  actionKey: string
}

/**
 * Row styles.
 *
 * Geometry: a row is two lines of text and one control, and it keeps that
 * height. The hint stays on one line and shows the rest on hover; "已覆盖 /
 * 恢复默认" sits beside the title, so nothing reflows when it appears. Where
 * hovering is no option (a touch screen, or a row reached with the keyboard)
 * the hint wraps instead. The separator stays on the row for the surfaces that
 * render rows directly (BashInitPanel); the settings section wraps rows in a
 * collapsing slot that owns its own separator, so the row border is dropped
 * there by the shared `:last-child` rule.
 *
 * Sizes and colors follow the host's own settings pages: 14px titles, 12px
 * hints and its switch (36x20); the other controls are in `controls.tsx`. Hints
 * sit halfway between label-secondary and label-tertiary, clear of the title in
 * the dark theme and still above 4.5:1 in the light one.
 *
 * Motion discipline: every moving control animates transform/opacity only
 * (GPU-composited); color transitions fire on hover/focus state changes
 * only. Everything is disabled under prefers-reduced-motion. All colors are
 * `--dsw-alias-*` host tokens (or color-mix of them), so light/dark themes
 * adapt automatically.
 */
const ROWS_CSS = `
.tp-row{display:flex;align-items:center;gap:16px;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l1);transition:background .16s ease}
.tp-row:last-child{border-bottom:none}
.tp-rowText{flex:1;min-width:0;display:flex;flex-direction:column}
.tp-rowTitle{font-size:14px;font-weight:400;line-height:20px;color:var(--dsw-alias-label-primary)}
.tp-rowTitleLine{display:flex;align-items:center;gap:4px;min-width:0;min-height:20px}
.tp-rowTitleLine .tp-rowTitle{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tp-infoBtn{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;padding:0;border:0;background:none;color:var(--dsw-alias-label-tertiary);cursor:help;border-radius:50%;flex:none;transition:color .16s ease}
.tp-infoBtn:hover,.tp-infoBtn:focus-visible{color:var(--dsw-alias-label-primary)}
.tp-infoBtn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.tp-rowDesc{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:400;line-height:18px;color:${HINT_TEXT}}
html:not([data-tp-pointer]) :is(.tp-row,.tp-orderItem,.tp-actionField):focus-within .tp-rowDesc{white-space:normal}
@media (hover: none){.tp-rowDesc{white-space:normal}}
.tp-srOnly{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.tp-badges{flex:none;display:inline-flex;align-items:center;gap:8px;margin-left:4px;white-space:nowrap}
.tp-badge{display:inline-flex;align-items:center;gap:5px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tp-reset{position:relative;border:none;background:none;padding:1px 0;font:inherit;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:color .16s ease}
.tp-reset::after{content:'';position:absolute;left:0;right:0;bottom:0;height:1px;border-radius:1px;background:currentColor;opacity:0;transform:scaleX(.6);transform-origin:left center;transition:opacity .16s ease,transform .2s cubic-bezier(.22,1,.36,1)}
.tp-reset:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.tp-reset:hover:not(:disabled)::after{opacity:.6;transform:scaleX(1)}
.tp-reset:disabled{cursor:default}
.tp-reset:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:2px}
.tp-numberField{flex:none;width:104px;font-variant-numeric:tabular-nums}
.tp-rowDesc.tp-problem{color:${ERROR_TEXT};animation:tp-soft-in .18s ease both}
.tp-selectAnchor{display:inline-flex;flex:none}
.tp-selectValue{max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tp-selectChevron{flex:none;color:var(--dsw-alias-label-tertiary);display:inline-flex;transition:transform .2s cubic-bezier(.22,1,.36,1)}
.tp-selectTrigger[aria-expanded="true"] .tp-selectChevron{transform:rotate(180deg)}
.tp-orderField{padding:8px 0 4px}
.tp-orderList{list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column}
/* The options sit straight in the settings card: indented under their title,
   their switches in the same column as every other switch of the card. */
.tp-orderItem{display:flex;align-items:center;gap:12px;margin:0 -4px;padding:6px 4px;border-radius:8px}
.tp-orderItem[data-active="false"] .tp-rowText{opacity:.6}
.tp-orderItem[data-dragged="true"]{background:var(--dsw-alias-interactive-bg-hover)}
/* One slot for the position and the grip that replaces it under the pointer. */
.tp-orderLead{flex:none;display:grid;place-items:center;width:16px;color:var(--dsw-alias-label-secondary)}
.tp-orderLead>*{grid-area:1/1;transition:opacity .16s ease}
.tp-orderIndex{font-size:13px;line-height:20px;font-variant-numeric:tabular-nums}
.tp-orderHandle{opacity:0}
.tp-orderItem[draggable="true"]{cursor:grab}
.tp-orderItem[draggable="true"]:hover .tp-orderHandle,.tp-orderItem[data-dragged="true"] .tp-orderHandle{opacity:1}
.tp-orderItem[draggable="true"]:hover .tp-orderIndex,.tp-orderItem[data-dragged="true"] .tp-orderIndex{opacity:0}
.tp-orderMoves{flex:none;display:inline-flex}
.tp-switch{position:relative;width:36px;height:20px;flex:none}
.tp-switch input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer;z-index:1}
.tp-switchTrack{position:absolute;inset:0;border-radius:999px;background:var(--dsw-alias-border-l3);transition:background .18s ease;pointer-events:none}
.tp-row:hover .tp-switchTrack{background:var(--dsw-alias-border-l4)}
.tp-switch input:checked+.tp-switchTrack{background:var(--dsw-alias-brand-primary)}
.tp-row:hover .tp-switch input:checked+.tp-switchTrack{background:var(--dsw-alias-brand-primary)}
.tp-switch input:focus-visible+.tp-switchTrack{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.tp-thumb{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:999px;background:var(--dsw-alias-switch-thumb);transition:transform .2s cubic-bezier(.34,1.3,.5,1),background .18s ease;transform-origin:left center;pointer-events:none}
.tp-switch input:checked~.tp-thumb{transform:translateX(16px);transform-origin:right center;background:var(--dsw-alias-label-primary-foreground)}
.tp-switch input:active:not(:disabled)~.tp-thumb{transform:scaleX(1.2)}
.tp-switch input:checked:active:not(:disabled)~.tp-thumb{transform:translateX(16px) scaleX(1.2)}
.tp-switch input:disabled{cursor:default}
.tp-switch input:disabled~.tp-switchTrack,.tp-switch input:disabled~.tp-thumb{opacity:.45}
.tp-actionField{display:flex;flex-direction:column;gap:6px;padding:8px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.tp-actionField:last-child{border-bottom:none}
.tp-actionHead{display:flex;align-items:center;gap:16px}
.tp-actionResult{margin:0;font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;animation:tp-soft-in .22s cubic-bezier(.22,1,.36,1) both}
.tp-actionResult[data-state="ok"]{color:var(--dsw-alias-label-secondary)}
.tp-actionResult[data-state="error"]{color:${ERROR_TEXT}}
.tp-nativeSummary{appearance:none;flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:0;border:0;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer;border-radius:4px}
.tp-nativeSummary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.tp-nativeState{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;line-height:20px;color:var(--dsw-alias-label-primary)}
.tp-nativeState[data-state="pending"]{color:var(--dsw-alias-label-secondary)}
.tp-nativeState[data-state="error"]{color:${ERROR_TEXT}}
.tp-nativeChevron{flex:none;display:inline-flex;color:var(--dsw-alias-label-tertiary);transition:transform .2s cubic-bezier(.22,1,.36,1)}
.tp-nativeSummary[aria-expanded="true"] .tp-nativeChevron{transform:rotate(180deg)}
.tp-nativeDetail{display:flex;flex-direction:column;gap:4px}
@keyframes tp-soft-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){
  .tp-row,.tp-reset,.tp-reset::after,.tp-selectChevron,.tp-nativeChevron,.tp-switchTrack,.tp-thumb,.tp-infoBtn,.tp-orderLead>*{transition:none}
  .tp-rowDesc.tp-problem,.tp-actionResult{animation:none}
}
`

/** The styles of rows and controls; the settings page puts them in place for everything on it. */
export function useRowStyles(): void {
  useStylesheet('tool-plus-controls', CONTROLS_CSS)
  useStylesheet('tool-plus-rows', ROWS_CSS)
  useInputModality()
}

/**
 * The left side of a row: its title line, and below it the hint on one line
 * with the full text on hover.
 */
export function RowText(props: {
  /** The title and what stands beside it. */
  children: ReactNode
  hint?: string
  /** Lets the control name the hint as its description. */
  hintId?: string
  /** The hint reports something that is wrong. */
  problem?: boolean
}): ReactNode {
  const { children, hint, hintId, problem = false } = props
  return (
    <div className="tp-rowText">
      <span className="tp-rowTitleLine">{children}</span>
      {hint === undefined ? null : <ClippedText id={hintId} className={'tp-rowDesc' + (problem ? ' tp-problem' : '')} text={hint} />}
    </div>
  )
}

/** The note beside the title of a changed setting, and the way back to the default. */
function RowBadges(props: {
  t: (key: BashPlusLocaleKey) => string
  overridden: boolean
  disabled: boolean
  onReset: () => void
}): ReactNode {
  const { t, overridden, disabled, onReset } = props
  if (!overridden) return null
  return (
    <span className="tp-badges">
      <span className="tp-badge"><span className="tp-dot" data-tone="info" />{t('overridden')}</span>
      <button type="button" className="tp-reset" disabled={disabled} onClick={onReset}>
        {t('reset')}
      </button>
    </span>
  )
}

/** 行标题：可选的信息图标，悬停/键盘聚焦时显示完整说明。 */
function RowTitle(props: {
  t: (key: BashPlusLocaleKey) => string
  labelKey: BashPlusLocaleKey
  tipKey?: BashPlusLocaleKey
  /** Shown behind the icon instead of the text of `tipKey`. */
  tipTable?: TipTable
  /** Text-entry/select rows: clicking the title focuses the control. */
  htmlFor?: string
  /** Switch rows: the title names the control via aria-labelledby instead of
   *  being a <label>, so clicking it stays inert and cannot flip the switch. */
  id?: string
}): ReactNode {
  const text = props.t(props.labelKey)
  const tip = props.tipTable ?? (props.tipKey === undefined ? undefined : props.t(props.tipKey))
  return (
    <>
      {props.htmlFor === undefined
        ? <span className="tp-rowTitle" id={props.id}>{text}</span>
        : <label className="tp-rowTitle" htmlFor={props.htmlFor}>{text}</label>}
      {tip === undefined ? null : <InfoTip content={tip} label={text + ' ' + props.t('tipLabel')} />}
    </>
  )
}

/**
 * Number row: same left-text / right-control anatomy as toggle and select
 * rows, with the input right-aligned at a fixed width. The title is wired to
 * the input (htmlFor), so clicking the title focuses the input; the
 * description and the rest of the row are inert — each side manages its own
 * interaction.
 */
export function NumberRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: NumberControl
  disabled: boolean
  onEdit: (field: string, text: string) => void
  onReset: (field: string) => void
}): ReactNode {
  const { t, control, disabled, onEdit, onReset } = props
  const inputId = useId()
  const descId = useId()
  return (
    <div className="tp-row">
      <RowText hint={control.invalid ? t('invalidNumber') : t(control.hintKey)} hintId={descId} problem={control.invalid}>
        <RowTitle t={t} labelKey={control.labelKey} tipKey={control.tipKey} htmlFor={inputId} />
        <RowBadges t={t} overridden={control.overridden} disabled={disabled} onReset={() => onReset(control.field)} />
      </RowText>
      {/* Announced on its own: the hint above is no live region. */}
      <span className="tp-srOnly" aria-live="polite">{control.invalid ? t('invalidNumber') : ''}</span>
      {/*
        A text box, not `type="number"`: the native control rejects partial
        input (".", "1e", "-") by reporting an empty value, which used to look
        like the user had cleared the field. Text keeps the draft verbatim and
        lets the validation above actually run.
      */}
      <input
        id={inputId}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        className="tp-field tp-numberField"
        disabled={disabled}
        value={control.text}
        placeholder={control.placeholder}
        aria-invalid={control.invalid || undefined}
        aria-describedby={descId}
        onChange={e => onEdit(control.field, e.target.value)}
      />
    </div>
  )
}

/** One entry of a selector: a choice, or the heading of the choices below it. */
export type SelectItem =
  | { readonly value: string; readonly label: string }
  | { readonly heading: string }

/** A selector with more entries than this gets a search box. */
const SEARCH_FROM_ITEMS = 12

/** Select row: Title + desc stacked on left, selector on right. */
export function SelectRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: SelectControl
  items: readonly SelectItem[]
  disabled: boolean
  open: boolean
  onOpenChange: (field: string | null) => void
  onEdit: (field: string, value: string) => void
  onReset: (field: string) => void
}): ReactNode {
  const { t, control, items, disabled, open, onOpenChange, onEdit, onReset } = props
  const [query, setQuery] = useState('')
  const triggerId = useId()
  const descId = useId()
  const current = items.find(item => 'value' in item && item.value === control.value) as { label: string } | undefined
  const close = (): void => { onOpenChange(null); setQuery('') }
  const searchable = items.length > SEARCH_FROM_ITEMS
  const needle = query.trim().toLowerCase()
  const entries = items
    .filter(item => needle === '' || ('value' in item && `${item.value} ${item.label}`.toLowerCase().includes(needle)))
    .map((item): MenuEntry => 'value' in item
      ? { id: item.value, label: item.label }
      : { type: 'label', id: `heading:${item.heading}`, text: item.heading })

  return (
    <div className="tp-row">
      <RowText hint={t(control.hintKey)} hintId={descId}>
        <RowTitle t={t} labelKey={control.labelKey} tipKey={control.tipKey} htmlFor={triggerId} />
        <RowBadges t={t} overridden={control.overridden} disabled={disabled} onReset={() => onReset(control.field)} />
      </RowText>
      <Menu
        className="tp-selectAnchor"
        open={open}
        portal
        align="end"
        onClose={close}
        selectedId={control.value}
        onSelect={(id) => { onEdit(control.field, id); close() }}
        items={entries}
        maxVisibleRows={searchable ? SEARCH_FROM_ITEMS : undefined}
        search={searchable ? { label: t('selectSearch'), value: query, onChange: setQuery, emptyMessage: t('selectNoMatch') } : undefined}
        anchor={(
          <button
            id={triggerId}
            type="button"
            className="tp-selectTrigger"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-describedby={descId}
            disabled={disabled}
            onClick={() => onOpenChange(open ? null : control.field)}
          >
            <span className="tp-selectValue">{current?.label ?? control.value}</span>
            <IconChevronDownOutlineRegular className="tp-selectChevron" />
          </button>
        )}
      />
    </div>
  )
}

/** The options of an order field side by side, in the order the field lists them. */
function comparisonTable(t: (key: BashPlusLocaleKey) => string, { labelKey, options, comparison }: OrderControl): TipTable | undefined {
  return comparison === undefined ? undefined : {
    head: [t(labelKey), ...comparison.points.map(t)],
    rows: options.map(option => [t(option.labelKey), ...(option.traits ?? []).map(t)]),
    note: t(comparison.noteKey),
  }
}

/**
 * Order row: a title, and below it every option with its position, a switch and
 * two buttons that move it. Options can be dragged as well. The ones switched
 * off stand at the end and have no position; the last one left cannot be
 * switched off, because an empty list would mean nothing.
 */
export function OrderRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: OrderControl
  disabled: boolean
  onEdit: (field: string, value: readonly string[]) => void
  onReset: (field: string) => void
}): ReactNode {
  const { t, control, disabled, onEdit, onReset } = props
  const [dragged, setDragged] = useState<string | null>(null)
  const baseId = useId()
  const on = control.value
  const shown = [
    ...on.flatMap(value => control.options.filter(option => option.value === value)),
    ...control.options.filter(option => !on.includes(option.value)),
  ]
  const move = (value: string, to: number): void => {
    if (to < 0 || to >= on.length) return
    const rest = on.filter(item => item !== value)
    onEdit(control.field, [...rest.slice(0, to), value, ...rest.slice(to)])
  }
  return (
    <div className="tp-orderField">
      <RowText hint={t(control.hintKey)}>
        <RowTitle t={t} labelKey={control.labelKey} tipKey={control.tipKey} tipTable={comparisonTable(t, control)} id={baseId} />
        <RowBadges t={t} overridden={control.overridden} disabled={disabled} onReset={() => onReset(control.field)} />
      </RowText>
      <ol className="tp-orderList" aria-labelledby={baseId}>
        {shown.map((option) => {
          const position = on.indexOf(option.value)
          const active = position !== -1
          const label = t(option.labelKey)
          return (
            <li
              key={option.value}
              className="tp-orderItem"
              data-active={active ? 'true' : 'false'}
              data-dragged={dragged === option.value ? 'true' : undefined}
              data-testid={`order-${control.field}-${option.value}`}
              draggable={active && !disabled}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', option.value)
                setDragged(option.value)
              }}
              onDragOver={(event) => {
                if (dragged === null || !active) return
                event.preventDefault()
                if (dragged !== option.value) move(dragged, position)
              }}
              onDrop={(event) => { event.preventDefault() }}
              onDragEnd={() => setDragged(null)}
            >
              <span className="tp-orderLead" aria-hidden="true">
                <span className="tp-orderIndex">{active ? position + 1 : ''}</span>
                <IconDragHandleOutlineRegular className="tp-orderHandle" />
              </span>
              <RowText hint={option.hintKey === undefined ? undefined : t(option.hintKey)}>
                <span className="tp-rowTitle" id={`${baseId}-${option.value}`}>{label}</span>
              </RowText>
              <span className="tp-orderMoves">
                <button type="button" className="tp-iconButton" disabled={disabled || position <= 0} aria-label={`${t('orderMoveUp')} ${label}`} onClick={() => move(option.value, position - 1)}>
                  <IconChevronUpOutlineRegular />
                </button>
                <button type="button" className="tp-iconButton" disabled={disabled || !active || position === on.length - 1} aria-label={`${t('orderMoveDown')} ${label}`} onClick={() => move(option.value, position + 1)}>
                  <IconChevronDownOutlineRegular />
                </button>
              </span>
              <span className="tp-switch">
                <input
                  type="checkbox"
                  aria-labelledby={`${baseId}-${option.value}`}
                  disabled={disabled || (active && on.length === 1)}
                  checked={active}
                  onChange={event => onEdit(control.field, event.target.checked ? [...on, option.value] : on.filter(item => item !== option.value))}
                />
                <span className="tp-switchTrack" />
                <span className="tp-thumb" />
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** Toggle row: Title + desc stacked on left, switch on right. */
export function ToggleRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: ToggleControl
  disabled: boolean
  onToggle: (field: string, checked: boolean) => void
  onReset: (field: string) => void
}): ReactNode {
  const { t, control, disabled, onToggle, onReset } = props
  const titleId = useId()
  const descId = useId()
  return (
    <div className="tp-row">
      <RowText hint={t(control.hintKey)} hintId={descId}>
        <RowTitle t={t} labelKey={control.labelKey} tipKey={control.tipKey} id={titleId} />
        <RowBadges t={t} overridden={control.overridden} disabled={disabled} onReset={() => onReset(control.field)} />
      </RowText>
      <span className="tp-switch">
        <input
          type="checkbox"
          aria-labelledby={titleId}
          aria-describedby={descId}
          disabled={disabled}
          checked={control.checked}
          onChange={e => onToggle(control.field, e.target.checked)}
        />
        <span className="tp-switchTrack" />
        <span className="tp-thumb" />
      </span>
    </div>
  )
}

/**
 * Action row: Title + desc stacked on left, a button on the right that calls
 * the host RPC endpoint named by `control.actionKey` (via the Connection
 * channel; the caller owns the RPC). The result line renders below, colored
 * by outcome (`ok` / `error`).
 */
export function ActionRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: ActionControl
  disabled: boolean
  running: boolean
  result: { ok: boolean; text: string } | null
  onRun: (actionKey: string) => void
}): ReactNode {
  const { t, control, disabled, running, result, onRun } = props
  return (
    <div className="tp-actionField">
      <div className="tp-actionHead">
        <RowText hint={t(control.hintKey)}><span className="tp-rowTitle">{t(control.labelKey)}</span></RowText>
        <ControlButton disabled={disabled || running} onClick={() => onRun(control.actionKey)}>
          {running ? t('browserProbeRunning') : t(control.labelKey)}
        </ControlButton>
      </div>
      {result !== null
        ? (
          <p className="tp-actionResult" role="status" data-state={result.ok ? 'ok' : 'error'}>
            {result.text}
          </p>
        )
        : null}
    </div>
  )
}
