/**
 * How a running call shows that it runs: a turning ring in place of the row's
 * glyph, and the time it has taken so far behind what it acts on.
 *
 * Several calls can run for minutes, so both are built to cost nothing: the ring
 * only ever changes its transform, which the compositor does by itself, and a
 * tick re-renders this one component and lays out nothing but its digits.
 * @module @xiaoso/dsh-tool-plus/web/client/Running
 */

import { useEffect, useState } from 'react'
import type { CardTranslate } from './row-utils.ts'

export function RunningRing() {
  return (
    <svg className="twc-ring" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 2a6 6 0 0 1 6 6" />
    </svg>
  )
}

/** `12 秒`, `1 分 5 秒`, `2 小时 3 分`. */
export function elapsedText(seconds: number, t: CardTranslate): string {
  if (seconds < 60) return t('elapsed.seconds', { seconds })
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('elapsed.minutes', { minutes, seconds: seconds % 60 })
  return t('elapsed.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

const secondsSince = (since: number): number => Math.floor((Date.now() - since) / 1_000)

/** Counts from the first full second on: most calls are over before that. */
export function Elapsed({ since, t }: { since: number; t: CardTranslate }) {
  const [seconds, setSeconds] = useState(() => secondsSince(since))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const tick = (): void => {
      setSeconds(secondsSince(since))
      timer = setTimeout(tick, 1_000 - Math.max(0, Date.now() - since) % 1_000)
    }
    tick()
    return () => { clearTimeout(timer) }
  }, [since])
  if (seconds < 1) return null
  // Hidden from assistive technology: the row is one button, and its name must not change every second.
  return (
    <>
      <span className="twc-sep" aria-hidden />
      <span className="twc-elapsed" aria-hidden>
        {elapsedText(seconds, t).split(/(\d+)/).map((part, index) => index % 2 === 0
          ? part
          : <span key={index} className="twc-digits" style={{ width: `${String(part.length)}ch` }}>{part}</span>)}
      </span>
    </>
  )
}
