/**
 * The preset groups of the 「全局」 tab.
 *
 * 「预设」 lists the two this plugin ships: one status each, and at most one
 * button when there is something to do. The second group lists every other
 * preset that uses official tools, with a switch that puts ours in their place;
 * the switches are saved with the rest of the page. It is folded, because most
 * people never need it, and opens by itself when one of them needs attention.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useEffect, useState, type ReactNode } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PresetStatusValue } from '../rpc/presets.ts'
import { ConfirmSwap, ControlButton, HINT_TEXT, Switch } from './controls.tsx'
import { useStylesheet } from './dom.ts'
import { SettingsGroup } from './group.tsx'
import type { BashPlusLocaleKey } from './locales.ts'
import {
  presetDiffRow,
  presetName,
  presetNeedsAttention,
  presetNeedsConfirm,
  presetResultText,
  presetSwitchable,
  presetSwitchLabel,
  presetUpdateTitle,
  presetView,
} from './preset-panel.ts'
import { InfoTip } from './tooltip.tsx'
import type { PresetsForm } from './use-presets.ts'

const CSS = `
.tp-row.tpp-row{flex-wrap:wrap;gap:4px 16px}
.tpp-row .tp-rowTitle{flex:1 0 auto;max-width:100%;overflow-wrap:anywhere}
.tpp-side{flex:0 1 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px 12px;margin-left:auto}
.tpp-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.tpp-side .tp-reset{font-size:12px}
.tpp-note{margin:0;padding:8px 0;font-size:12px;line-height:18px;color:${HINT_TEXT}}
.tpp-note+.tp-row{border-top:1px solid var(--dsw-alias-border-l1)}
.tpp-dialog.tpp-dialog{width:min(820px,92vw);max-width:min(820px,92vw)}
.tpp-dialogBody{max-height:min(62vh,560px);overflow:auto}
.tpp-diff{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px;line-height:18px}
.tpp-diff th{position:sticky;top:0;padding:8px 16px 8px 0;text-align:left;font-weight:500;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.tpp-diff th:first-child{width:44%}
.tpp-diff td{padding:8px 16px 8px 0;vertical-align:top;color:var(--dsw-alias-label-primary);border-top:1px solid var(--dsw-alias-border-l1);overflow-wrap:anywhere;white-space:pre-wrap}
.tpp-diff td:first-child{color:var(--dsw-alias-label-secondary)}
`

/** One preset: its name, what there is to say, what there is to do, and for others the switch. */
function PresetRow(props: {
  t: (key: BashPlusLocaleKey) => string
  preset: PresetStatusValue
  form: PresetsForm
  disabled: boolean
  onNotice: (text: string, ok: boolean) => void
  onShowChanges: (preset: PresetStatusValue) => void
}): ReactNode {
  const { t, preset, form, disabled, onNotice, onShowChanges } = props
  const [asking, setAsking] = useState(false)
  const [running, setRunning] = useState(false)
  const { status, tone, detail, action } = presetView(t, preset)
  const on = form.isOn(preset)

  const run = (): void => {
    if (action === undefined) return
    setAsking(false)
    setRunning(true)
    void form.run(preset, action).then((result) => {
      setRunning(false)
      onNotice(presetResultText(t, preset, action, result), result.ok)
    })
  }

  return (
    <div className="tp-row tpp-row" data-testid={`preset-${preset.id}`}>
      <span className="tp-rowTitle">{presetName(t, preset)}</span>
      <ConfirmSwap
        className="tpp-side"
        question={asking && action !== undefined
          ? { text: t('presetUpdateConfirm'), yes: t('presetUpdate'), no: t('presetCancel'), onYes: run, onNo: () => setAsking(false) }
          : null}
      >
        {status === undefined ? null : (
          <span className="tpp-status">
            {tone === undefined ? null : <span className="tp-dot" data-tone={tone} aria-hidden="true" />}
            {status}
            {detail === undefined ? null : <InfoTip content={detail} label={`${status} ${t('tipLabel')}`} />}
          </span>
        )}
        {/* A switch that was moved decides first what the preset is; the rest can wait for the save. */}
        {on !== preset.on ? null : (
          <>
            {action === 'update' && preset.changes.length > 0
              ? <button type="button" className="tp-reset" onClick={() => onShowChanges(preset)}>{t('presetDiffOpen')}</button>
              : null}
            {action === undefined ? null : (
              <ControlButton disabled={disabled} onClick={() => { if (presetNeedsConfirm(preset, action)) setAsking(true); else run() }}>
                {t(running ? 'presetWorking' : action === 'sync' ? 'presetRepair' : 'presetUpdate')}
              </ControlButton>
            )}
          </>
        )}
        {presetSwitchable(preset)
          ? <Switch aria-label={presetSwitchLabel(t, preset)} disabled={disabled} checked={on} onChange={checked => form.toggle(preset, checked)} />
          : null}
      </ConfirmSwap>
    </div>
  )
}

/** What an update would change, item by item. */
function ChangesDialog(props: { t: (key: BashPlusLocaleKey) => string; preset: PresetStatusValue; onClose: () => void }): ReactNode {
  const { t, preset, onClose } = props
  return (
    <Modal
      open
      onClose={onClose}
      className="tpp-dialog"
      contentClassName="tpp-dialogBody"
      title={presetUpdateTitle(t, preset)}
      closeLabel={t('presetDiffClose')}
      description={preset.edited ? t('presetDiffHint') : undefined}
    >
      <table className="tpp-diff">
        <thead>
          <tr>
            <th scope="col">{t('presetDiffItem')}</th>
            <th scope="col">{t('presetDiffNow')}</th>
            <th scope="col">{t('presetDiffNext')}</th>
          </tr>
        </thead>
        <tbody>
          {preset.changes.map((change) => {
            const { item, now, next } = presetDiffRow(t, change)
            return <tr key={item}><td className="tp-code">{item}</td><td>{now}</td><td>{next}</td></tr>
          })}
        </tbody>
      </table>
    </Modal>
  )
}

export function PresetPanel(props: {
  t: (key: BashPlusLocaleKey) => string
  form: PresetsForm
  /** The page is being saved. */
  disabled: boolean
  onNotice: (text: string, ok: boolean) => void
}): ReactNode {
  const { t, form, onNotice } = props
  const [shown, setShown] = useState<PresetStatusValue | null>(null)
  const [open, setOpen] = useState(false)
  useStylesheet('tool-plus-preset-panel', CSS)

  const { list } = form
  const others = (list?.presets ?? []).filter(({ own }) => !own)
  // It opens for a preset that needs attention, and stays open once that is dealt with.
  const attention = others.some(preset => presetNeedsAttention(t, preset))
  useEffect(() => { if (attention) setOpen(true) }, [attention])

  if (list === undefined || !list.writable) {
    const reason = list !== undefined ? 'presetNoProfile' : form.loading ? 'presetLoading' : 'presetUnavailable'
    return <SettingsGroup title={t('groupPresets')}><p className="tpp-note" role="status">{t(reason)}</p></SettingsGroup>
  }

  const row = (preset: PresetStatusValue): ReactNode => (
    <PresetRow key={preset.id} t={t} preset={preset} form={form} disabled={props.disabled || form.busy} onNotice={onNotice} onShowChanges={setShown} />
  )
  const on = others.filter(form.isOn).length
  return (
    <>
      <SettingsGroup title={t('groupPresets')}>{list.presets.filter(({ own }) => own).map(row)}</SettingsGroup>
      {others.length === 0 ? null : (
        <SettingsGroup
          title={t('groupOtherPresets')}
          fold={{ open, onToggle: () => setOpen(!open), note: on === 0 ? undefined : t('presetsOn').replace('{count}', String(on)) }}
        >
          <p className="tpp-note">{t('groupOtherPresetsHint')}</p>
          {others.map(row)}
        </SettingsGroup>
      )}
      {shown === null ? null : <ChangesDialog t={t} preset={shown} onClose={() => setShown(null)} />}
    </>
  )
}
