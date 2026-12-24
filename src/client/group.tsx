/**
 * A heading and the card below it: the one shape every part of the settings
 * page has. A group can fold away behind its heading.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useRef, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useInert, useStylesheet } from './dom.ts'

const GROUP_CSS = `
.tps-rowSlot{display:grid;grid-template-rows:1fr;opacity:1;transition:grid-template-rows .2s cubic-bezier(.22,1,.36,1),opacity .16s ease,visibility .2s}
/* Collapsed rows keep their 1px separator transparent: a zero-height box still
   paints its border, and three stacked collapsed slots showed up as a 3px line. */
.tps-rowSlot[data-open="false"]{grid-template-rows:0fr;opacity:0;visibility:hidden}
.tps-rowSlot[data-open="false"]>.tps-rowSlotInner{border-bottom-color:transparent}
/* The 4px horizontal padding keeps the focused control's outline inside the
   clipping box; the matching negative margin keeps every column exactly where
   it was, so only the hairline runs 4px wider on each side. */
.tps-rowSlotInner{min-width:0;min-height:0;overflow:hidden;padding:0 4px;margin:0 -4px;border-bottom:1px solid transparent;border-bottom-color:var(--dsw-alias-border-l1);transition:border-bottom-color .2s ease}
.tps-rowSlot[data-last="true"]>.tps-rowSlotInner{border-bottom:none}
/* A whole card has room for outlines inside; overhanging it would make the page scroll sideways. */
.tps-group>.tps-rowSlot>.tps-rowSlotInner{padding:0;margin:0}
.tps-group{display:flex;flex-direction:column}
.tps-groupTitle{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);margin:0 0 4px}
.tps-groupToggle{appearance:none;display:inline-flex;align-items:center;gap:6px;margin:0;padding:0;border:0;background:none;font:inherit;color:inherit;cursor:pointer;border-radius:4px}
.tps-groupToggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.tps-groupChevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .2s cubic-bezier(.22,1,.36,1)}
.tps-groupToggle[aria-expanded="false"] .tps-groupChevron{transform:rotate(-90deg)}
.tps-groupNote{margin-left:8px;font-size:12px;font-weight:400;color:var(--dsw-alias-label-secondary)}
.tps-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-settings-card-fill);padding:0 14px}
@media (prefers-reduced-motion: reduce){.tps-rowSlot,.tps-groupChevron{transition:none}}
`

/**
 * A part that eases open and shut, and draws the line below itself.
 *
 * What is shut stays mounted at zero height instead of vanishing, so showing
 * or hiding a row (a strategy switch, a master toggle) eases the card to its
 * new height instead of cutting 36px out of the layout. It is `inert`: its
 * controls are neither focusable nor read out.
 */
export function RowSlot(props: { open: boolean; last: boolean; children: ReactNode }): ReactNode {
  const { open, last, children } = props
  const slotRef = useRef<HTMLDivElement | null>(null)
  useStylesheet('tool-plus-group', GROUP_CSS)
  useInert(slotRef, !open)
  return (
    <div
      ref={slotRef}
      className="tps-rowSlot"
      data-open={open ? 'true' : 'false'}
      data-last={last ? 'true' : undefined}
    >
      <div className="tps-rowSlotInner">{children}</div>
    </div>
  )
}

export function SettingsGroup(props: {
  title: string
  /** Makes the group fold; `note` stands beside the heading while it is shut. */
  fold?: { open: boolean; onToggle: () => void; note?: string }
  children: ReactNode
}): ReactNode {
  const { title, fold, children } = props
  useStylesheet('tool-plus-group', GROUP_CSS)
  if (fold === undefined) {
    return (
      <section className="tps-group">
        <h4 className="tps-groupTitle">{title}</h4>
        <div className="tps-card">{children}</div>
      </section>
    )
  }
  const { open, onToggle, note } = fold
  return (
    <section className="tps-group">
      <h4 className="tps-groupTitle">
        <button type="button" className="tps-groupToggle" aria-expanded={open} onClick={onToggle}>
          {title}
          <IconChevronDownOutlineRegular className="tps-groupChevron" />
        </button>
        {open || note === undefined ? null : <span className="tps-groupNote">{note}</span>}
      </h4>
      <RowSlot open={open} last>
        <div className="tps-card">{children}</div>
      </RowSlot>
    </section>
  )
}
