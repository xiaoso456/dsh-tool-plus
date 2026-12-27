/**
 * The two buttons behind a running bash command: move it to the background, and
 * stop it. Only the host knows whether a call can still be reached, so the row
 * asks as soon as the command has run for a moment. The buttons then keep their
 * place unseen until someone is at the row: they appear together with the trace
 * pill beside them, and nothing moves.
 * @module @xiaoso/dsh-tool-plus/web/client/CallControls
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { IconLayersOutlineRegular, IconStopFillRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { createWebConnectionRpc } from '../../client/web-connection-rpc.ts'
import {
  BASH_CALL_ACT_ENDPOINT, BASH_CALL_ACTIONS_ENDPOINT, type BashCallAction, type BashCallActionsValue,
  type BashCallTarget,
} from '../../rpc/bash-calls.ts'
import { TOOL_PLUS_RPC_CHANNEL } from '../../rpc/channel.ts'
import type { CardTranslate } from './row-utils.ts'

/** Most commands are over before this, and are never asked about. */
const FIRST_ASK_MS = 300
/** The longest pause between two questions, with someone at the row and without. */
const ATTENDED_PAUSE_MS = 1_000
const UNATTENDED_PAUSE_MS = 5_000
/** How long a failure stays readable. */
const FAILURE_MS = 4_000

const connection = createWebConnectionRpc()

async function request<Value>(endpoint: string, payload: object): Promise<Value> {
  const result = await connection.call(TOOL_PLUS_RPC_CHANNEL, endpoint, payload)
  if (!result.ok) throw new Error(result.error.message)
  return result.value as Value
}

export interface CallControlsProps extends BashCallTarget {
  /** Someone is at the row: pointing at it, on it with the keyboard, or on a screen that cannot tell. */
  attended: boolean
  t: CardTranslate
}

export function CallControls({ sessionId, callId, jobId, attended, t }: CallControlsProps) {
  const [actions, setActions] = useState<readonly BashCallAction[]>([])
  /** What a request is under way for: the call itself, or the job it became. */
  const [sentFor, setSentFor] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  /** A finished job never runs again, so its row stops asking. */
  const jobEnded = useRef(false)

  useEffect(() => {
    if (jobEnded.current) return
    const longest = attended ? ATTENDED_PAUSE_MS : UNATTENDED_PAUSE_MS
    let left = false
    let timer: ReturnType<typeof setTimeout>
    const ask = async (pause: number): Promise<void> => {
      let next: readonly BashCallAction[]
      try {
        next = (await request<BashCallActionsValue>(BASH_CALL_ACTIONS_ENDPOINT, { sessionId, callId, jobId })).actions
      } catch {
        // Refused (a paired device may look but not touch) or out of reach: coming to the row asks again.
        if (!left) setActions([])
        return
      }
      if (left) return
      setActions(next)
      if (jobId === undefined) {
        // What a call offers holds until it ends, and then this row is drawn anew.
        if (next.length > 0) return
      } else {
        jobEnded.current = next.length === 0
        if (jobEnded.current || !attended) return
      }
      timer = setTimeout(() => { void ask(Math.min(pause * 2, longest)) }, pause)
    }
    timer = setTimeout(() => { void ask(FIRST_ASK_MS) }, attended ? 0 : FIRST_ASK_MS)
    return () => {
      left = true
      clearTimeout(timer)
    }
  }, [attended, sessionId, callId, jobId])

  useEffect(() => {
    if (!failed) return
    const timer = setTimeout(() => { setFailed(false) }, FAILURE_MS)
    return () => { clearTimeout(timer) }
  }, [failed])

  // A call that has just become a job can still be stopped; no need to wait for the host to say so.
  const offered = jobId === undefined ? actions : actions.filter(action => action === 'stop')
  if (offered.length === 0 && !failed) return null

  const self = jobId ?? callId
  const act = async (action: BashCallAction): Promise<void> => {
    setFailed(false)
    setSentFor(self)
    try {
      await request(BASH_CALL_ACT_ENDPOINT, { sessionId, callId, jobId, action })
      // Accepted or already over. A call's row now changes by itself; a job's row stays as it is.
      if (jobId === undefined) return
      jobEnded.current = true
      setActions([])
    } catch {
      setSentFor(null)
      setFailed(true)
    }
  }
  const button = (action: BashCallAction, label: string, icon: ReactNode) => offered.includes(action) && (
    <Tooltip label={label} side="top" portal>
      <button type="button" className="twc-control" data-action={action} aria-label={label} disabled={sentFor === self} onClick={() => { void act(action) }}>
        {icon}
      </button>
    </Tooltip>
  )

  return (
    <span className="twc-controls" data-failed={failed || undefined}>
      {failed && <span className="twc-controlFailed" role="status">{t('bash.actionFailed')}</span>}
      {button('background', t('bash.moveToBackground'), <IconLayersOutlineRegular size={14} />)}
      {button('stop', t('bash.stop'), <IconStopFillRegular size={14} />)}
    </span>
  )
}
