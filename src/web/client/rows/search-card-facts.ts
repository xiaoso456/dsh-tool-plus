/**
 * Collapsed-summary facts for the `grep` / `ast_grep` / `glob` cards.
 *
 * The row's summary is the search's *subject* — `pattern` for grep, `pat` for
 * ast_grep, the path pattern for glob — so the one question the collapsed head
 * could not answer is "which tree was searched?", and the counts sat in the
 * folded body. That reads worst on an empty result: a bare `Grep · zzz` looks
 * like a bad pattern rather than like a search of the wrong directory.
 *
 * Two facts therefore ride the head as a trailing fragment, after the summary
 * and outside its ellipsis:
 *  - the scope, taken from the call's own `path` argument. Only `matches`
 *    shapes take it: a glob's `path` argument *is* its pattern, which the
 *    summary already shows, so repeating it as a scope would claim a second
 *    fact out of one argument. A call without `path` searched the workspace
 *    root — naming no scope is honest, inventing one is not;
 *  - the count, or "no results" instead of a zero count (a zero count is what
 *    the empty-state failure reads as, not what it says).
 *
 * The scope is bounded by {@link clipScope}: a narrow row clips both in
 * proportion, so an unbounded target path would squeeze the subject — the
 * pattern, the one thing the head is for — down to `exp…`.
 *
 * The counting labels are the {@link searchBlockLabels} adapter the block body
 * already uses, so the head and the body say the same thing in the same words,
 * including the "showing N of M" wording of a capped payload.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/search-card-facts
 */

import type { SearchCardMeta } from '../../contract.ts'
import type { CardTranslate } from '../row-utils.ts'
import { displayPathList } from '../card-paths.ts'
import { argText, searchBlockLabels } from '../row-utils.ts'

/** Longest scope the collapsed head shows, in characters. */
const SCOPE_MAX = 28

/**
 * Bound an over-long scope to a row-sized maximum, keeping its tail and
 * starting at a path boundary.
 *
 * The fragment sits outside the summary's ellipsis and never shrinks, so an
 * unbounded target — an absolute path outside the workspace, the common case
 * in a temp tree — would consume the row and leave the subject at `exp…`. The
 * tail is the end worth keeping: the leaf names the tree, the drive letter and
 * the user name do not.
 * @param scope - the already workspace-shortened scope.
 * @returns the scope, or its tail behind a leading ellipsis.
 */
function clipScope(scope: string): string {
  if (scope.length <= SCOPE_MAX) return scope
  // One character of the budget is the ellipsis itself.
  const tail = scope.slice(scope.length - SCOPE_MAX + 1)
  // Drop the segment the cut landed inside: a half name reads as a typo.
  const boundary = tail.search(/[\\/]/)
  return boundary <= 0 ? `…${tail}` : `…${tail.slice(boundary)}`
}

/**
 * The search card's collapsed trailing fragment: the scope the call searched,
 * then what the search found.
 * @param args - the call's parsed arguments, or `null` when its head is gone.
 * @param meta - the Host-projected search metadata (already narrowed).
 * @param cwd - the session workspace root, for shortening an absolute scope.
 * @param t - the card translate seat.
 * @param home - the host account's home directory, for shortening a scope below it.
 * @returns the facts, in reading order.
 */
export function searchCardFacts(
  args: Record<string, unknown> | null,
  meta: SearchCardMeta,
  cwd: string | undefined,
  t: CardTranslate,
  home?: string | undefined,
): string[] {
  const facts: string[] = []

  if (meta.shape === 'matches') {
    const scope = argText(args, 'path')
    if (scope !== null) facts.push(t('search.scope', { path: clipScope(displayPathList(scope, cwd, home)) }))
  }

  if (meta.total === 0) {
    // "No results" rather than "0 matches": the empty state is the failure the
    // head has to read as, and a zero count does not say which failure it was.
    facts.push(t('search.noResults'))
  } else if (meta.shape === 'matches') {
    const shown = meta.files.reduce((count, file) => count + file.matches.length, 0)
    facts.push(searchBlockLabels(t).matchesSummary(shown, meta.total, meta.files.length, meta.truncated))
  } else {
    facts.push(searchBlockLabels(t).pathsSummary(meta.paths.length, meta.total, meta.truncated))
  }

  return facts
}
