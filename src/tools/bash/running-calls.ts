/**
 * The bash calls the model is waiting for, and what the user asked of them.
 *
 * The tool enters a call here for as long as it runs and says what it can do on
 * request; the card's buttons reach it by session and call id. A call takes one
 * request: from then on it offers nothing.
 * @module @xiaoso/dsh-tool-plus/bash/running-calls
 */

import type { BashCallAction } from '../../rpc/bash-calls.ts'

export interface RunningCall {
  /** Aborts when the user asks for something. */
  readonly signal: AbortSignal
  readonly asked: BashCallAction | undefined
  /** The call is over. */
  close: () => void
}

interface Entry {
  actions: readonly BashCallAction[]
  ask: (action: BashCallAction) => void
}

const entries = new Map<string, Entry>()

const keyOf = (sessionId: string, callId: string): string => JSON.stringify([sessionId, callId])

export function openRunningCall(sessionId: string, callId: string, actions: readonly BashCallAction[]): RunningCall {
  const key = keyOf(sessionId, callId)
  const controller = new AbortController()
  let asked: BashCallAction | undefined
  const entry: Entry = {
    actions,
    ask: (action) => {
      asked = action
      entry.actions = []
      controller.abort()
    },
  }
  entries.set(key, entry)
  return {
    signal: controller.signal,
    get asked() { return asked },
    close: () => {
      if (entries.get(key) === entry) entries.delete(key)
    },
  }
}

/** What the user can ask of this call right now. */
export function callActions(sessionId: string, callId: string): readonly BashCallAction[] {
  return entries.get(keyOf(sessionId, callId))?.actions ?? []
}

/** Ask it; false when the call does not offer that, or is over. */
export function askCall(sessionId: string, callId: string, action: BashCallAction): boolean {
  const entry = entries.get(keyOf(sessionId, callId))
  if (entry === undefined || !entry.actions.includes(action)) return false
  entry.ask(action)
  return true
}
