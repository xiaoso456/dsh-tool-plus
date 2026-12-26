/**
 * The trailing facts of a card's head. A narrow row clips them in proportion to
 * the summary, so neither can push the other out.
 * @module @xiaoso/dsh-tool-plus/web/client/Facts
 */

import { useMemo } from 'react'
import { TextShimmer, diffTotals, type DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives'

/** One fact after the head's separator dot. `whole` is for a word or two that says nothing once clipped. */
export function Fact({ text, whole = false }: { text: string; whole?: boolean }) {
  return (
    <span className="twc-suffix" data-whole={whole || undefined}>
      <span className="twc-sep" data-shimmer-decoration aria-hidden />
      <TextShimmer className="twc-clip">{text}</TextShimmer>
    </span>
  )
}

/** A list of short facts. */
export function Facts({ items }: { items: readonly string[] }) {
  return items.map((item, index) => <Fact key={index} text={item} />)
}

/** How many lines a change adds and removes. */
export function DiffTotals({ diffs }: { diffs: DiffHunk[] }) {
  const { added, removed } = useMemo(() => diffTotals(diffs), [diffs])
  return (
    <span className="twc-totals">
      <TextShimmer className="twc-added">{`+${String(added)}`}</TextShimmer>{' '}
      <TextShimmer className="twc-removed">{`-${String(removed)}`}</TextShimmer>
    </span>
  )
}
