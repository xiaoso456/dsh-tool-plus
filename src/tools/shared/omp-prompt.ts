/**
 * Turn an OMP tool prompt into a DSH tool description.
 *
 * The `.md` prompts and `editDescription(mode)` stay exactly as upstream wrote
 * them. What DSH does differently is stated next to each tool as a list of
 * adaptations, so an upgrade shows what still needs changing.
 */
import { prompt as ompPrompt } from '@oh-my-pi/pi-utils'

/** An upstream sentence and what DSH says instead. */
export type PromptAdaptation = readonly [upstream: string, replacement: string]

export interface OmpPromptOptions {
  /** Template variables; missing ones are falsy, which drops upstream's sections about tools DSH lacks. */
  vars?: Record<string, boolean | string>
  adapt?: readonly PromptAdaptation[]
}

/**
 * Render the prompt. Throws on a malformed template and on an adaptation whose
 * upstream sentence is gone: a description that quietly keeps promising a
 * missing feature is worse than a failed test run after an upgrade.
 */
export function renderOmpPrompt(text: string, { vars = {}, adapt = [] }: OmpPromptOptions = {}): string {
  let adapted = text.replaceAll('\r\n', '\n')
  for (const [upstream, replacement] of adapt) {
    if (!adapted.includes(upstream)) throw new Error(`OMP prompt no longer contains: ${upstream}`)
    adapted = adapted.replace(upstream, () => replacement)
  }
  return ompPrompt.render(adapted, vars).replace(/\n{3,}/g, '\n\n').trim()
}
