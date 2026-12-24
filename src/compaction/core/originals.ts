/**
 * The document that holds what a compaction takes out of the conversation, in
 * upstream's layout: numbered regions, so a placeholder can name the one it stands for.
 * @module @xiaoso/dsh-tool-plus/compaction/core/originals
 */

export interface Original {
  readonly label: string
  readonly tokens: number
  readonly text: string
}

export function renderOriginals(originals: readonly Original[]): string {
  return originals.map(({ label, tokens, text }, index) => `### region ${index + 1} (${label}, ~${tokens} tok)\n\n${text}\n`).join('\n')
}
