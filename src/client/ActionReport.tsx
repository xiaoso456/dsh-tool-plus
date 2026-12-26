/**
 * The answer of a settings page button: the outcome with an icon, the measured
 * values as bars, and what can be done about it. All text lines up in one
 * column, with the icons in another to its left.
 * @module @xiaoso/dsh-tool-plus/client
 */

import type { ReactNode } from 'react'
import {
  IconCheckCircleOutlineRegular, IconFolderCloseRegular, IconRefreshOutlineRegular, IconShieldOutlineRegular,
  IconWarningOutlineRegular, IconWarningTriangleOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ActionAdvice, ActionResult } from './action-result.ts'
import { ERROR_TEXT, HINT_TEXT } from './controls.tsx'
import { useStylesheet } from './dom.ts'

const REPORT_CSS = `
.tp-report{display:flex;flex-direction:column;gap:12px;padding:6px 0 4px;font-size:12px;line-height:18px;color:${HINT_TEXT}}
.tp-reportLine{display:grid;grid-template-columns:16px minmax(0,1fr);column-gap:8px}
.tp-reportLine>svg{width:16px;height:16px;margin-top:1px}
.tp-reportLine>:last-child{grid-column:2}
.tp-reportText{font-size:13px;color:var(--dsw-alias-label-primary)}
.tp-reportLine[data-tone]>div>.tp-reportText{font-weight:500}
.tp-reportLine[data-tone="ok"]>svg{color:var(--dsw-alias-state-success-primary)}
.tp-reportLine[data-tone="warn"]>svg{color:var(--dsw-alias-state-warn-primary)}
.tp-reportLine[data-tone="error"]>svg{color:${ERROR_TEXT}}
.tp-reportDetail{white-space:pre-wrap;overflow-wrap:anywhere}
.tp-figures{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:4px 12px}
.tp-figure{display:contents}
.tp-figureTrack{height:6px;border-radius:3px;background:var(--dsw-alias-interactive-bg-hover)}
.tp-figureBar{height:100%;min-width:3px;border-radius:3px;background:var(--dsw-alias-label-tertiary)}
.tp-figureValue{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.tp-figure[data-wrong="true"] .tp-figureBar{background:var(--dsw-alias-state-warn-primary)}
.tp-figure[data-wrong="true"] .tp-figureValue{font-weight:600;color:var(--dsw-alias-label-primary)}
.tp-advice{display:flex;flex-direction:column;gap:8px}
`

const TONE_ICON = {
  ok: IconCheckCircleOutlineRegular,
  warn: IconWarningTriangleOutlineRegular,
  error: IconWarningOutlineRegular,
}

const ADVICE_ICON: Record<ActionAdvice['icon'], typeof IconFolderCloseRegular> = {
  folder: IconFolderCloseRegular,
  shield: IconShieldOutlineRegular,
  switch: IconRefreshOutlineRegular,
}

export function ActionReport(props: { result: ActionResult }): ReactNode {
  const { tone, text, detail, figures, advice } = props.result
  useStylesheet('tool-plus-report', REPORT_CSS)
  const ToneIcon = TONE_ICON[tone]
  return (
    <div className="tp-report">
      <div className="tp-reportLine" data-tone={tone}>
        <ToneIcon aria-hidden="true" />
        <div>
          <div className="tp-reportText">{text}</div>
          {detail === undefined ? null : <div className="tp-reportDetail">{detail}</div>}
        </div>
      </div>
      {figures === undefined ? null : (
        <div className="tp-reportLine">
          <div className="tp-figures">
            {figures.map(({ label, value, share, wrong }) => (
              <div key={label} className="tp-figure" data-wrong={wrong}>
                <span>{label}</span>
                <div className="tp-figureTrack" aria-hidden="true"><div className="tp-figureBar" style={{ width: `${share * 100}%` }} /></div>
                <span className="tp-figureValue">{value}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {advice === undefined ? null : (
        <div className="tp-advice">
          <div className="tp-reportLine"><div>{advice.title}</div></div>
          {advice.items.map(({ icon, text: what, cost }) => {
            const AdviceIcon = ADVICE_ICON[icon]
            return (
              <div key={what} className="tp-reportLine">
                <AdviceIcon aria-hidden="true" />
                <div>
                  <div className="tp-reportText">{what}</div>
                  <div>{cost}</div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
