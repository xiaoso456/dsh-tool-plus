/**
 * The one set of controls every settings surface uses: button, icon button,
 * text field, select trigger, switch, status, and a question asked in place.
 *
 * They follow the host's settings pages: a control inside a card has a gray
 * fill and no border, because the card already draws one. Ours are 30px high
 * where the host's are 36px, to match the tighter rows. Radii come in three
 * steps: 8px for what sits in a list, 10px for controls, 12px for surfaces.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'

/** Error text mixes in label-primary: the host's token alone reaches only 3.7:1 in the dark theme. */
export const ERROR_TEXT = 'color-mix(in srgb,var(--dsw-alias-state-error-primary) 70%,var(--dsw-alias-label-primary))'

/** Hints: between label-secondary and label-tertiary, which alone is too faint in the light theme. */
export const HINT_TEXT = 'color-mix(in srgb,var(--dsw-alias-label-secondary),var(--dsw-alias-label-tertiary))'

export const CONTROLS_CSS = `
.tp-button,.tp-field,.tp-selectTrigger{box-sizing:border-box;height:30px;border:0;border-radius:10px;background:var(--dsw-alias-bg-module-platform);font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.tp-button,.tp-selectTrigger{appearance:none;flex:none;display:inline-flex;align-items:center;gap:6px;padding:0 12px;white-space:nowrap;cursor:pointer;transition:background .16s ease,color .16s ease,transform .1s ease}
.tp-button{justify-content:center}
.tp-button:hover:not(:disabled),.tp-selectTrigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.tp-button:active:not(:disabled),.tp-selectTrigger:active:not(:disabled){transform:scale(.97)}
.tp-button:disabled,.tp-selectTrigger:disabled,.tp-field:disabled{opacity:.45;cursor:default}
.tp-button[aria-disabled="true"]{opacity:.45;pointer-events:none}
.tp-runLabels{display:grid;justify-items:center}
.tp-runLabels>span{grid-area:1/1}
.tp-runLabels>[data-shown="false"]{visibility:hidden}
.tp-button[data-tone="primary"]{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.tp-button[data-tone="primary"]:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.tp-button[data-tone="danger"]{color:${ERROR_TEXT}}
.tp-button[data-tone="danger"]:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.tp-iconButton{appearance:none;flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:none;color:var(--dsw-alias-label-secondary);cursor:pointer;transition:background .16s ease,color .16s ease}
.tp-iconButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.tp-iconButton:disabled{opacity:.3;cursor:default}
:is(.tp-button,.tp-iconButton,.tp-selectTrigger):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.tp-field{min-width:0;padding:0 10px}
textarea.tp-field{height:auto;padding:8px 12px;resize:vertical}
.tp-field[data-code="true"],.tp-code{font-family:var(--ds-font-family-code);font-size:12px}
.tp-field::placeholder{color:var(--dsw-alias-label-tertiary);opacity:1}
/* A text box counts as focus-visible however it was reached, so this one ring serves mouse and keyboard. */
.tp-field:focus-visible{outline:1px solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.tp-field[aria-invalid="true"]{outline:1px solid ${ERROR_TEXT};outline-offset:-1px}
.tp-hint{margin:0;font-size:12px;line-height:18px;color:${HINT_TEXT}}
.tp-problem{color:${ERROR_TEXT}}
.tp-dot{flex:none;width:6px;height:6px;border-radius:999px;background:var(--dsw-alias-label-tertiary)}
.tp-dot[data-tone="info"]{background:var(--dsw-alias-state-business-primary)}
.tp-dot[data-tone="ok"]{background:var(--dsw-alias-state-success-primary)}
.tp-dot[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary)}
.tp-dot[data-tone="error"]{background:var(--dsw-alias-state-error-primary)}
.tp-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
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
.tp-confirmRest[hidden]{display:none}
.tp-confirm{flex:1 1 100%;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}
.tp-confirmText{flex:1 1 240px;margin:0 8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
@media (prefers-reduced-motion: reduce){.tp-button,.tp-selectTrigger,.tp-iconButton,.tp-switchTrack,.tp-thumb{transition:none}}
`

/**
 * What a button does: `primary` finishes the job, `danger` carries out
 * something that cannot be undone. A button that only asks first is neither.
 */
export type ControlTone = 'default' | 'primary' | 'danger'

export function ControlButton(props: {
  tone?: ControlTone
  buttonRef?: Ref<HTMLButtonElement>
} & ButtonHTMLAttributes<HTMLButtonElement>): ReactNode {
  const { tone = 'default', buttonRef, className, ...rest } = props
  return <button ref={buttonRef} type="button" className={className === undefined ? 'tp-button' : 'tp-button ' + className} data-tone={tone} {...rest} />
}

/**
 * A button that says so while its work runs. All of its labels take up room all
 * the time, so its width stays put. It also keeps the focus while it runs, which
 * `disabled` would drop: a row shows its whole hint while the focus is in it.
 */
export function RunButton(props: {
  /** Every text the button ever shows. */
  labels: readonly string[]
  shown: string
  running: boolean
  disabled: boolean
  /** The id of what the button is for, where its text does not say. */
  describedBy?: string
  onRun: () => void
}): ReactNode {
  const { labels, shown, running, disabled, describedBy, onRun } = props
  return (
    <ControlButton disabled={disabled} aria-disabled={running || undefined} aria-describedby={describedBy} onClick={() => { if (!running) onRun() }}>
      <span className="tp-runLabels">
        {labels.map(label => <span key={label} data-shown={label === shown}>{label}</span>)}
      </span>
    </ControlButton>
  )
}

/** How something stands, in a word or two at the end of its row; the dot is left out when there is nothing to judge. */
export function StatusText(props: { tone?: 'info' | 'ok' | 'warn' | 'error'; children: ReactNode }): ReactNode {
  const { tone, children } = props
  return (
    <span className="tp-status">
      {tone === undefined ? null : <span className="tp-dot" data-tone={tone} aria-hidden="true" />}
      {children}
    </span>
  )
}

/** An on/off switch. What it switches is named by the text around it (`aria-labelledby`) or by `aria-label`. */
export function Switch(props: { checked: boolean; onChange: (checked: boolean) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'onChange'>): ReactNode {
  const { onChange, ...rest } = props
  return (
    <span className="tp-switch">
      <input type="checkbox" {...rest} onChange={event => onChange(event.target.checked)} />
      <span className="tp-switchTrack" />
      <span className="tp-thumb" />
    </span>
  )
}

export interface Question {
  text: string
  yes: string
  no: string
  onYes: () => void
  onNo: () => void
}

/**
 * Buttons that give way to a question in the same place. Focus goes to the
 * safe answer, and back to where it was once the question is gone. Esc is the
 * safe answer too, and does not reach the dialog around it.
 */
export function ConfirmSwap(props: { question: Question | null; className: string; children: ReactNode }): ReactNode {
  const { question, className, children } = props
  const asking = question !== null
  const noRef = useRef<HTMLButtonElement | null>(null)
  const origin = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (asking) {
      origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      noRef.current?.focus()
      return
    }
    if (origin.current?.isConnected === true) origin.current.focus()
    origin.current = null
  }, [asking])
  return (
    <>
      <div className={'tp-confirmRest ' + className} hidden={asking}>{children}</div>
      {question === null ? null : (
        <div
          className="tp-confirm"
          role="group"
          aria-label={question.text}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            question.onNo()
          }}
        >
          <p className="tp-confirmText" role="alert">{question.text}</p>
          <ControlButton buttonRef={noRef} onClick={question.onNo}>{question.no}</ControlButton>
          <ControlButton tone="danger" onClick={question.onYes}>{question.yes}</ControlButton>
        </div>
      )}
    </>
  )
}
