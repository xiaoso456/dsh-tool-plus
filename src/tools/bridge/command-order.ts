/**
 * Calls of one step that look at files wait for the shell commands before them.
 *
 * The host runs the calls of a step side by side when their tools allow it, and
 * starts them in the order the model wrote them. Upstream's rule for commands
 * (`packages/ai/src/tool-effects.ts`): beside each other and beside earlier
 * reads, while a later read waits for them, since they may have made what it
 * reads. Writes need nothing here: their tools do not allow company, so the host
 * runs each alone. PTC programs schedule their calls by the same rules.
 *
 * A command is over for this purpose when its call returns, also when that
 * leaves it to the background.
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-tools'

const COMMAND = 'bash'

/** Tools that may run side by side and look at files, the host's own included. */
const READS_FILES: ReadonlySet<string> = new Set(['read', 'grep', 'glob', 'ast_grep', 'read_image', 'document_render'])

export function installCommandOrder(ctx: Context): void {
  const running = new WeakMap<object, Set<Promise<unknown>>>()

  // First in line and without awaiting anything before a command is entered:
  // the wrappers behind this one may take a different time for each call.
  ctx.on('tools/execute', async (exec, next) => {
    const session = exec.agent?.session
    if (session === undefined) return next()
    if (exec.name === COMMAND) {
      const commands = running.get(session) ?? new Set()
      running.set(session, commands)
      const call = next()
      commands.add(call)
      try {
        return await call
      } finally {
        commands.delete(call)
      }
    }
    const earlier = running.get(session)
    if (READS_FILES.has(exec.name) && earlier !== undefined && earlier.size > 0) {
      await settledOrAborted([...earlier], exec.signal)
    }
    return next()
  }, { prepend: true })
}

/** An aborted wait just ends: the host turns the call away by itself. */
async function settledOrAborted(calls: Array<Promise<unknown>>, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return
  const { promise: aborted, resolve } = Promise.withResolvers<void>()
  const onAbort = (): void => { resolve() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await Promise.race([Promise.allSettled(calls), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
