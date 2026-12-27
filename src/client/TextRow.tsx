/**
 * The row of a `text` field and the dialog that edits it.
 *
 * The dialog has a save button of its own, so it writes the field right away
 * instead of staging it for the page's save bar. Esc, the backdrop and 取消 all
 * go through `requestClose`, which asks before it drops an unsaved text.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useId, useState, type ReactNode } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { ConfirmSwap, ControlButton, type Question } from './controls.tsx'
import { useStylesheet } from './dom.ts'
import type { BashPlusLocaleKey } from './locales.ts'
import { RowBadges, RowText, RowTitle, type TextControl } from './rows.tsx'

const CSS = `
.tpt-dialog.tpt-dialog{width:min(640px,100%)}
.tpt-body{display:flex;flex-direction:column;gap:12px}
.tpt-body textarea.tp-field{width:100%;min-height:140px;line-height:20px}
.tpt-templates{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.tpt-footer{flex:1;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:8px}
.tpt-notice{flex:1;min-width:0}
`

/** A text to start from. */
export interface TextTemplate {
  label: string
  text: string
}

export function TextRow(props: {
  t: (key: BashPlusLocaleKey) => string
  control: TextControl
  /** What an empty text stands for; shown greyed out in the empty editor. */
  defaultText: string
  templates: readonly TextTemplate[]
  disabled: boolean
  /** Writes the text; false when the host did not take it. */
  onCommit: (field: string, value: string) => Promise<boolean>
  onSaved: () => void
  onReset: (field: string) => void
}): ReactNode {
  const { t, control, defaultText, templates, disabled, onCommit, onSaved, onReset } = props
  const titleId = useId()
  const descId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [asking, setAsking] = useState(false)
  useStylesheet('tool-plus-text-row', CSS)

  const change = (text: string): void => { setDraft(text); setFailed(false) }
  const close = (): void => { setDraft(null); setFailed(false); setAsking(false) }
  const requestClose = (): void => {
    if (saving) return
    if (asking) setAsking(false)
    else if (draft !== null && draft !== control.value) setAsking(true)
    else close()
  }
  const save = async (): Promise<void> => {
    if (saving || draft === null) return
    setSaving(true)
    const text = draft.trim()
    // The default typed out is still the default: stored, it would miss later changes to it.
    const accepted = await onCommit(control.field, text === defaultText ? '' : text)
    setSaving(false)
    if (!accepted) return setFailed(true)
    close()
    onSaved()
  }

  const question: Question | null = asking
    ? { text: t('cmdCloseHint'), yes: t('cmdCloseDiscard'), no: t('cmdCloseKeep'), onYes: close, onNo: () => setAsking(false) }
    : null

  return (
    <div className="tp-row">
      <RowText hint={control.hintKey === undefined ? undefined : t(control.hintKey)} hintId={descId}>
        <RowTitle t={t} labelKey={control.labelKey} tipKey={control.tipKey} id={titleId} />
        <RowBadges t={t} overridden={control.overridden} disabled={disabled} onReset={() => onReset(control.field)} />
      </RowText>
      <ControlButton
        aria-label={`${t('bashInitEdit')} ${t(control.labelKey)}`}
        aria-describedby={descId}
        disabled={disabled}
        onClick={() => change(control.value)}
      >
        {t('bashInitEdit')}
      </ControlButton>
      <Modal
        open={draft !== null}
        onClose={requestClose}
        title={t(control.labelKey)}
        closeLabel={t('cmdClose')}
        className="tpt-dialog"
        footer={(
          <ConfirmSwap question={question} className="tpt-footer">
            <p className={'tp-hint tpt-notice' + (failed ? ' tp-problem' : '')} role="status">{failed ? t('saveFailed') : t('textEditorBlank')}</p>
            <ControlButton onClick={requestClose} disabled={saving}>{t('bashInitCancel')}</ControlButton>
            <ControlButton tone="primary" onClick={() => void save()} disabled={saving}>{t(saving ? 'saving' : 'save')}</ControlButton>
          </ConfirmSwap>
        )}
      >
        <div className="tpt-body">
          <div className="tpt-templates" role="group" aria-label={t('textEditorTemplates')}>
            <span className="tp-hint">{t('textEditorTemplates')}</span>
            {[{ label: t('textEditorDefault'), text: '' }, ...templates].map(({ label, text }) => (
              <ControlButton key={label} disabled={saving} onClick={() => change(text)}>{label}</ControlButton>
            ))}
          </div>
          <textarea
            className="tp-field"
            data-modal-autofocus
            aria-label={t(control.labelKey)}
            spellCheck={false}
            disabled={saving}
            placeholder={defaultText}
            value={draft ?? ''}
            onChange={event => change(event.target.value)}
          />
        </div>
      </Modal>
    </div>
  )
}
