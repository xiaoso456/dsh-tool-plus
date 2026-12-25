/**
 * A heading and the card below it: the one shape every part of the settings
 * page has. A group can fold away behind its heading.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { prefersReducedMotion, useStylesheet } from './dom.ts'

const GROUP_CSS = `
.tps-rowSlot{border-bottom:1px solid var(--dsw-alias-border-l1)}
.tps-rowSlot[data-last="true"]{border-bottom:none}
.tps-group{display:flex;flex-direction:column}
.tps-groupTitle{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary);margin:0 0 4px}
.tps-groupHead{display:flex;align-items:baseline;justify-content:space-between;gap:16px}
.tps-groupHead>.tp-reset{font-size:12px}
.tps-groupToggle{appearance:none;display:inline-flex;align-items:center;gap:6px;margin:0;padding:0;border:0;background:none;font:inherit;color:inherit;cursor:pointer;border-radius:4px}
.tps-groupToggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.tps-groupChevron{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .2s cubic-bezier(.22,1,.36,1)}
.tps-groupToggle[aria-expanded="false"] .tps-groupChevron{transform:rotate(-90deg)}
.tps-groupNote{margin-left:8px;font-size:12px;font-weight:400;color:var(--dsw-alias-label-secondary)}
.tps-card{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-settings-card-fill);padding:0 14px}
@media (prefers-reduced-motion: reduce){.tps-groupChevron{transition:none}}
`

/**
 * A part that can be shut. Shut, it takes no room and neither the keyboard nor
 * a screen reader gets in, but what was entered there stays.
 *
 * Opening changes the layout once, and the content then eases in with opacity
 * and transform alone, which the GPU does by itself. Easing the height instead
 * would lay the page out anew on every frame.
 */
export function Reveal(props: { open: boolean; children: ReactNode }): ReactNode {
  const { open, children } = props
  const ref = useRef<HTMLDivElement | null>(null)
  const wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (open && !wasOpen.current && !prefersReducedMotion()) {
      ref.current?.animate(
        [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' },
      )
    }
    wasOpen.current = open
  }, [open])
  return <div ref={ref} hidden={!open}>{children}</div>
}

/** One row of a card that other settings can hide, with the line below it. */
export function RowSlot(props: { open: boolean; last: boolean; children: ReactNode }): ReactNode {
  const { open, last, children } = props
  useStylesheet('tool-plus-group', GROUP_CSS)
  return (
    <Reveal open={open}>
      <div className="tps-rowSlot" data-last={last ? 'true' : undefined}>{children}</div>
    </Reveal>
  )
}

export function SettingsGroup(props: {
  title: string
  /** Makes the group fold; `note` stands beside the heading while it is shut. */
  fold?: { open: boolean; onToggle: () => void; note?: string }
  /** Something to do for the whole group, at the far end of the heading; only for a group that does not fold. */
  action?: { label: string; onClick: () => void }
  children: ReactNode
}): ReactNode {
  const { title, fold, action, children } = props
  useStylesheet('tool-plus-group', GROUP_CSS)
  if (fold === undefined) {
    return (
      <section className="tps-group">
        <div className="tps-groupHead">
          <h4 className="tps-groupTitle">{title}</h4>
          {action === undefined ? null : <button type="button" className="tp-reset" onClick={action.onClick}>{action.label}</button>}
        </div>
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
      <Reveal open={open}>
        <div className="tps-card">{children}</div>
      </Reveal>
    </section>
  )
}
