/**
 * Wire contract of what a user may do to a bash call from its card
 * (`bash/call*`): move it to the background, or stop it.
 * @module @xiaoso/dsh-tool-plus/rpc/bash-calls
 */

/** Endpoint that says what can be done to one call right now. */
export const BASH_CALL_ACTIONS_ENDPOINT = 'bash/callActions'

/** Endpoint that does it. */
export const BASH_CALL_ACT_ENDPOINT = 'bash/callAct'

export type BashCallAction = 'background' | 'stop'

/** The call a card draws; `jobId` once it has moved to the background. */
export interface BashCallTarget {
  sessionId: string
  callId: string
  jobId?: string
}

/** bash/callActions result; empty when the call is over, or not running yet. */
export interface BashCallActionsValue {
  actions: readonly BashCallAction[]
}

/** bash/callAct request. */
export interface BashCallActPayload extends BashCallTarget {
  action: BashCallAction
}

/** bash/callAct result: false when the call ended before the request arrived. */
export interface BashCallActValue {
  accepted: boolean
}
