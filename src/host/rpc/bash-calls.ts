/**
 * What the two buttons on a bash card do. A call the model still waits for is
 * reached through the tool itself; one that has moved to the background is an
 * ordinary job of the session, and stopping it reads to the model exactly like
 * the host's own stop button.
 * @module @xiaoso/dsh-tool-plus/host/rpc/bash-calls
 */

import type { JobRegistry, JobView } from '@deepseek-ai/dsh-jobs'
import { SessionId } from '@deepseek-ai/dsh-session'
import {
  BASH_CALL_ACT_ENDPOINT,
  BASH_CALL_ACTIONS_ENDPOINT,
  type BashCallActionsValue,
  type BashCallActValue,
  type BashCallTarget,
} from '../../rpc/bash-calls.ts'
import { askCall, callActions } from '../../tools/bash/running-calls.ts'
import { asRecord, RpcBadRequest, type RpcEndpoints } from './endpoints.ts'

/** The reason dsh gives when a person stops a job in its own interface. */
const STOPPED_IN_UI = 'cancelled by the user'

function targetOf(request: Record<string, unknown> | undefined): BashCallTarget {
  const { sessionId, callId, jobId } = request ?? {}
  if (typeof sessionId !== 'string' || typeof callId !== 'string') throw new RpcBadRequest('sessionId and callId must be strings')
  if (jobId !== undefined && typeof jobId !== 'string') throw new RpcBadRequest('jobId must be a string when provided')
  return { sessionId, callId, ...jobId === undefined ? {} : { jobId } }
}

export function bashCallEndpoints(jobs: () => JobRegistry | undefined): RpcEndpoints {
  const runningJob = ({ sessionId, jobId }: BashCallTarget): JobView | undefined =>
    jobs()?.list(SessionId(sessionId)).find(({ id, status }) => id === jobId && status === 'running')

  return {
    [BASH_CALL_ACTIONS_ENDPOINT]: (payload): BashCallActionsValue => {
      const target = targetOf(asRecord(payload))
      if (target.jobId === undefined) return { actions: callActions(target.sessionId, target.callId) }
      return { actions: runningJob(target) === undefined ? [] : ['stop'] }
    },
    [BASH_CALL_ACT_ENDPOINT]: (payload): BashCallActValue => {
      const request = asRecord(payload)
      const target = targetOf(request)
      const action = request?.action
      if (action !== 'background' && action !== 'stop') throw new RpcBadRequest('action must be "background" or "stop"')
      if (target.jobId === undefined) return { accepted: askCall(target.sessionId, target.callId, action) }
      const job = action === 'stop' ? runningJob(target) : undefined
      if (job === undefined) return { accepted: false }
      return { accepted: jobs()?.kill(job.id, SessionId(target.sessionId), STOPPED_IN_UI) === 'requested' }
    },
  }
}
