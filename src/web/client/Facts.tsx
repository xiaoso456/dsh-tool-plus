/**
 * The trailing facts of a card's head. A narrow row clips them in proportion to
 * the summary, so neither can push the other out.
 * @module @xiaoso/dsh-tool-plus/web/client/Facts
 */

import { useMemo } from 'react'
import { TextShimmer, diffTotals, type DiffHunk } from '@deepseek-ai/dsh-client-ui-primitives'

/** A list of short facts, each after the head's separator dot. */
export function Facts({ items }: { items: readonly string[] }) {
  return items.map((item, index) => (
    <span key={index} className="twc-suffix">
      <span className="twc-sep" data-shimmer-decoration aria-hidden />
      <TextShimmer className="twc-clip">{item}</TextShimmer>
    </span>
  ))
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
