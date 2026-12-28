/**
 * The note at the end of a summary that says where the conversation it replaced
 * can be looked up.
 * @module @xiaoso/dsh-tool-plus/compaction/core/history-note
 */

const NOTE = /<earlier-conversation>[\s\S]*?<\/earlier-conversation>\s*/g

/**
 * Put the note at the end of a summary. One that is there already goes, as a
 * summary that continues another may have copied it.
 */
export function withHistoryNote(summary: string, note: string | undefined): string {
  const body = summary.replace(NOTE, '').trimEnd()
  return note === undefined ? body : `${body}\n\n<earlier-conversation>\n\n${note}\n\n</earlier-conversation>`
}
