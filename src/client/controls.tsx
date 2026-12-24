/**
 * The one set of controls every settings surface uses: button, icon button,
 * text field, select trigger, status dot, and a question asked in place.
 *
 * They follow the host's settings pages: a control inside a card has a gray
 * fill and no border, because the card already draws one. Ours are 30px high
 * where the host's are 36px, to match the tighter rows. Radii come in three
 * steps: 8px for what sits in a list, 10px for controls, 12px for surfaces.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'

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
.tp-confirmRest[hidden]{display:none}
.tp-confirm{flex:1 1 100%;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}
.tp-confirmText{flex:1 1 240px;margin:0 8px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
@media (prefers-reduced-motion: reduce){.tp-button,.tp-selectTrigger,.tp-iconButton{transition:none}}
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
