/**
 * Which glyph a row leads with. A row keeps its tool's glyph in every state, as
 * the shipped rows do; the outcome is told by the text and the badge.
 *
 * Two of the eight card keys are this plugin's own tools, so they are absent
 * from the shipped name table. They take the family whose shipped glyph
 * describes the act — a structural search reads like `grep`, an atomic edit
 * writes like `edit` — rather than the shipped `others` sparkle, which would
 * make the two cards this plugin is the only home of look like unknown tools.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/card-leading
 */

/** Glyph families of the shipped leading table. */
export type CardLeadingGlyph = 'bash' | 'read' | 'edit' | 'search' | 'others'

/**
 * Wire tool name to glyph family: the shipped name table for the six keys this
 * plugin shadows, plus its own two tools.
 */
const GLYPH_BY_TOOL: Record<string, CardLeadingGlyph> = {
  bash: 'bash',
  read: 'read',
  write: 'edit',
  edit: 'edit',
  grep: 'search',
  glob: 'search',
  ast_grep: 'search',
  ast_edit: 'edit',
}

/**
 * Glyph family a row leads with.
 * @param toolName - the call's wire tool name, when the node carries one.
 * @returns the family, or `others` (the shipped generic glyph) for an unknown name.
 */
export function leadingGlyph(toolName: string | null | undefined): CardLeadingGlyph {
  if (typeof toolName !== 'string') return 'others'
  return GLYPH_BY_TOOL[toolName] ?? 'others'
}
