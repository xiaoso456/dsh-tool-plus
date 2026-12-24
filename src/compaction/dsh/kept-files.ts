/**
 * Text a compaction takes out of the conversation, kept in the host's spill
 * store: the place where the tools leave outputs that were too long.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/kept-files
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-spill'
import { splitPathAndSel } from '../../tools/omp/tools/path-utils.ts'

/** The store's layout: one directory per session, named after a hash of its id. */
const SPILL_FILE = /[\\/]session-[0-9a-f]{12}[\\/][^\\/]+$/

export function isKeptFile(path: string): boolean {
  return SPILL_FILE.test(splitPathAndSel(path).path)
}

/** Resolves to the path of the file, or undefined when it could not be written. */
export async function keepText(ctx: Context, { id: sessionId }: Session, text: string): Promise<string | undefined> {
  try {
    const saved = await ctx.get('spillStore')?.saveText({
      owner: { sessionId },
      source: { kind: 'session-reference', sessionId, label: 'compacted tool outputs' },
      suggestedName: 'compacted-outputs.txt',
      content: text,
    })
    return saved?.locator
  } catch (error) {
    ctx.logger.warn(`compaction: the full tool outputs could not be saved: ${String(error)}`)
    return undefined
  }
}
