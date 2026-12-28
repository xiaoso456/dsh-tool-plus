/**
 * The host's own log of a session. It is only ever appended to, so everything a
 * compaction replaced is still in it.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/session-log
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import { shellFinds } from '../../tools/bash/dsh-cmds-install.ts'

/** The part of the host's `sessionPersistence` used here; the package that declares it is not among our dependencies. */
interface SessionStore {
  stat(id: string): Promise<{ location?: { kind: string; path: string } } | undefined>
}

/** The log as the shell writes its path. Undefined with a store that keeps no file per session. */
async function logPath(ctx: Context, { id }: Session): Promise<string | undefined> {
  const store = ctx.get('sessionPersistence' as never) as SessionStore | undefined
  const location = (await store?.stat(id))?.location
  return location?.kind === 'jsonl' ? location.path.replaceAll('\\', '/') : undefined
}

/** Tells the model where the log is and how to search it. Undefined when there is none, or none it could read. */
export async function sessionLogNote(ctx: Context, session: Session): Promise<string | undefined> {
  try {
    const file = await logPath(ctx, session)
    if (file === undefined) return undefined
    // The host can be told not to compress.
    const compressed = file.endsWith('.zstd')
    if (compressed && !await shellFinds('zstdcat')) return undefined
    const search = "grep -oE '.{0,200}WORD.{0,200}'"
    // The host shows a summary as Markdown, where a single line break is only a space.
    return [
      `The conversation before this point is complete in the session log: ${file}`,
      `It is ${compressed ? 'zstd-compressed ' : ''}JSON Lines, one event per line, and lines can be very long. Search it with bash and print only the surroundings of a match:`,
      `\`\`\`sh\n${compressed ? `zstdcat < "${file}" | ${search}` : `${search} "${file}"`}\n\`\`\``,
      'Do this when you need an exact detail that the summary leaves out.',
    ].join('\n\n')
  } catch (error) {
    ctx.logger.warn(`compaction: the session log could not be found: ${String(error)}`)
    return undefined
  }
}
