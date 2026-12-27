/**
 * What the user may do to a bash call from its card, asked the way the card
 * asks it: move a running command to the background, or stop it, and what the
 * model is told about it.
 */
import { describe, expect, it, vi } from 'vitest'
import { bashCallEndpoints } from '../../src/host/rpc/bash-calls.ts'
import { answerRpc } from '../../src/host/rpc/endpoints.ts'
import type { BashCallAction, BashCallTarget } from '../../src/rpc/bash-calls.ts'
import { pluginHost, type Conversation, type PluginHost } from '../support/plugin-host.ts'

/** Nothing moves to the background unless it is asked to. */
const WAITING = { autoBackgroundMs: 0 }
const JOB = /^\[backgrounded as job (\S+) \(moved to background by the user\), deadline \d+s total; result arrives as follow-up; never poll\]$/m

/** The two endpoints, for one conversation. */
function card({ ctx }: PluginHost, { agent }: Conversation) {
  const endpoints = bashCallEndpoints(() => ctx.get('jobs'))
  const call = async (endpoint: string, payload: object): Promise<any> => {
    const result = await answerRpc(endpoints, endpoint, payload)
    return result.ok ? result.value : result.error
  }
  const target = (callId: string, jobId?: string): BashCallTarget => ({ sessionId: agent.id, callId, ...jobId === undefined ? {} : { jobId } })
  const actions = async (callId: string, jobId?: string): Promise<BashCallAction[]> => (await call('bash/callActions', target(callId, jobId))).actions
  return {
    call,
    actions,
    act: async (action: BashCallAction, callId: string, jobId?: string): Promise<boolean> =>
      (await call('bash/callAct', { ...target(callId, jobId), action })).accepted,
    /** Wait until the call can be reached; its shell may still be starting. */
    offers: (callId: string, expected: BashCallAction[]) =>
      vi.waitFor(async () => expect(await actions(callId)).toEqual(expected), { timeout: 15_000 }),
  }
}

/** Long enough for the command to have printed its first line. */
const printed = () => new Promise(resolve => setTimeout(resolve, 500))

describe('a running call', () => {
  it('moved to the background says who did it, runs on, and reports as any job does', async () => {
    const host = await pluginHost(WAITING)
    const conversation = host.conversation()
    const { actions, act, offers } = card(host, conversation)
    await conversation.bash('export KEPT=yes')
    const { callId, result } = conversation.begin('bash', { command: 'echo early; sleep 2; echo "late [$KEPT]"' })
    await offers(callId, ['background', 'stop'])
    await printed()
    expect(await act('background', callId)).toBe(true)
    const started = await result
    expect(started).toMatchObject({ isError: false, text: expect.stringMatching(JOB) })
    expect(started.text).toMatch(/^early\n/)

    // The call is over; what is left is a job, and that can still be stopped.
    const jobId = JOB.exec(started.text)![1]!
    expect(await actions(callId)).toEqual([])
    expect(await act('stop', callId)).toBe(false)
    expect(await actions(callId, jobId)).toEqual(['stop'])
    expect(await conversation.jobOutput({ ...started, text: `backgrounded as job ${jobId}` })).toBe('early\nlate [yes]\n')
    expect(await actions(callId, jobId)).toEqual([])
    expect(await act('stop', callId, jobId)).toBe(false)
  })

  it('stopped, returns what it printed and who stopped it, and leaves nothing behind', async () => {
    const host = await pluginHost(WAITING)
    const conversation = host.conversation()
    const { act, offers, actions } = card(host, conversation)
    await conversation.bash('export KEPT=yes')
    const { callId, result } = conversation.begin('bash', { command: 'echo early; sleep 30; echo late' })
    await offers(callId, ['background', 'stop'])
    await printed()
    expect(await act('stop', callId)).toBe(true)
    expect(await actions(callId)).toEqual([])
    const { text, isError } = await result
    expect(isError).toBe(false)
    expect(text).toMatch(/^early\n+(\[took [\d.]+s\]\n)?\[stopped by the user\]$/)
    expect(host.ctx.jobs.list(conversation.agent.id)).toEqual([])
    // It ended as the call's own result, not as a follow-up besides.
    expect(conversation.mail.take()).toEqual([])
    expect((await conversation.bash('echo "[$KEPT]"')).text).toContain('[yes]')
  })

  it('can only be stopped when there is no room for another job', async () => {
    const host = await pluginHost({ ...WAITING, maxBackgroundJobs: 1 })
    const conversation = host.conversation()
    const { act, offers } = card(host, conversation)
    const other = await conversation.bash('sleep 30', { async: true })
    const { callId, result } = conversation.begin('bash', { command: 'echo early; sleep 30' })
    await offers(callId, ['stop'])
    await printed()
    expect(await act('background', callId)).toBe(false)
    expect(await act('stop', callId)).toBe(true)
    expect((await result).text).toMatch(/^early\n[^]*\[stopped by the user\]$/)

    const jobId = /as job (\S+),/.exec(other.text)![1]!
    expect(await act('stop', 'any', jobId)).toBe(true)
    // The words of the host's own stop button.
    await vi.waitFor(() => expect(conversation.mail.take().join()).toContain('cancelled by the user'))
  })
})

it('a call of another session, a finished one or a malformed request is left alone', async () => {
  const host = await pluginHost(WAITING)
  const [mine, theirs] = [host.conversation(), host.conversation()]
  const { callId, result } = mine.begin('bash', { command: 'sleep 1.5; echo done' })
  await card(host, mine).offers(callId, ['background', 'stop'])
  expect(await card(host, theirs).actions(callId)).toEqual([])
  expect(await card(host, theirs).act('stop', callId)).toBe(false)
  expect((await result).text).toContain('done')
  const { actions, act, call } = card(host, mine)
  expect(await actions(callId)).toEqual([])
  expect(await act('background', callId)).toBe(false)
  for (const payload of [{}, { sessionId: 1, callId }, { sessionId: mine.agent.id, callId, jobId: 7 }]) {
    expect(await call('bash/callActions', payload)).toMatchObject({ code: 'bad-request' })
  }
  expect(await call('bash/callAct', { sessionId: mine.agent.id, callId, action: 'explode' })).toMatchObject({ code: 'bad-request' })
})
