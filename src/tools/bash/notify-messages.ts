/**
 * Tells an agent about the output lines its background jobs were asked to
 * report (OMP `session/async-notify.ts`): the notice starts a turn when the
 * agent is idle and joins the next step otherwise. Whatever is reported before
 * the agent takes the notice is folded into it.
 * @module @xiaoso/dsh-tool-plus/bash/notify-messages
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { boundContextSummary, createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tool-jobs'
import { renderOmpPrompt, type PromptAdaptation } from '../shared/omp-prompt.ts'
import { NOTIFY_MAX_LINES, type NotifyBatch, type NotifyChannel, type NotifySource } from './notify.ts'
import asyncNotifyMd from './prompts/tools/async-notify.md' with { type: 'text' }

/** dsh has no `proc://`; a job's output is read with `job_output`. */
const ADAPT: readonly PromptAdaptation[] = [
  ['read proc://{{ report.id }} for the output', 'read `job_output` {{ report.id }} for the output'],
]

/** One job's share of a notice. */
interface NotifyReport extends NotifySource, NotifyBatch {
  running: boolean
}

interface PendingNotice {
  messageId: UserMessage['id']
  reports: ReadonlyMap<string, NotifyReport>
}

/** The newest notice of each agent; it may have been taken already. */
const newest = new WeakMap<Agent, PendingNotice>()

/** @param owner - looks up the agent that started the job; nothing is sent once it is gone. */
export function openNotifyChannel(owner: () => Agent | undefined, source: NotifySource): NotifyChannel {
  return {
    send(batch) {
      const agent = owner()
      if (agent === undefined) return
      const report: NotifyReport = { ...source, ...batch, running: true }
      const waiting = newest.get(agent)
      if (waiting !== undefined && replace(agent, waiting, withReport(waiting.reports, report))) return
      const reports = new Map([[source.id, report]])
      const message = buildNotice(reports)
      newest.set(agent, { messageId: message.id, reports })
      if (agent.status === 'idle') agent.followup(message)
      else agent.inject(message)
    },
    closed() {
      const agent = owner()
      const waiting = agent && newest.get(agent)
      const report = waiting?.reports.get(source.id)
      if (report !== undefined) replace(agent!, waiting!, new Map(waiting!.reports).set(source.id, { ...report, running: false }))
    },
  }
}

/** Put a new version in the place of a notice the agent has not taken yet; false when it has. */
function replace(agent: Agent, waiting: PendingNotice, reports: PendingNotice['reports']): boolean {
  const message = buildNotice(reports)
  if (!agent.inbox.replace(waiting.messageId, message)) return false
  newest.set(agent, { messageId: message.id, reports })
  return true
}

/** A job's batches merge into one report that holds its first {@link NOTIFY_MAX_LINES} lines. */
function withReport(reports: PendingNotice['reports'], next: NotifyReport): PendingNotice['reports'] {
  const known = reports.get(next.id)
  if (known === undefined) return new Map(reports).set(next.id, next)
  const lines = [...known.lines, ...next.lines]
  return new Map(reports).set(next.id, {
    ...next,
    lines: lines.slice(0, NOTIFY_MAX_LINES),
    omitted: known.omitted + next.omitted + Math.max(0, lines.length - NOTIFY_MAX_LINES),
  })
}

function buildNotice(byId: PendingNotice['reports']): UserMessage {
  const reports = [...byId.values()]
  const text = renderOmpPrompt(asyncNotifyMd, {
    adapt: ADAPT,
    // The command, its regex and its output are text the job controls: none of it may close the notice or forge one.
    vars: {
      reports: reports.map(report => ({
        ...report,
        command: escapeHarnessTags(commandIdentity(report.command)),
        pattern: escapeHarnessTags(report.pattern),
        lines: report.lines.map(escapeHarnessTags),
      })),
    },
  })
  const lines = reports.reduce((sum, report) => sum + report.lines.length + report.omitted, 0)
  const summary = `${reports.map(({ command }) => `bash ${commandIdentity(command)}`).join(', ')} [notify: ${lines} matching ${lines === 1 ? 'line' : 'lines'}]`
  return createUserMessage({
    content: [{ type: 'text', text }],
    // The host's own kind for news of a background job, so the chat titles it as such.
    source: { kind: 'tool-jobs', form: 'notice', summary: boundContextSummary(summary) },
  })
}

const COMMAND_IDENTITY_MAX_CHARS = 400

/** A command on one line, its middle elided so commands differing only at the end stay distinct (OMP). */
function commandIdentity(command: string): string {
  const oneLine = command.trim().replace(/\r\n|\r|\n/g, '\\n')
  if (oneLine.length <= COMMAND_IDENTITY_MAX_CHARS) return oneLine
  const keep = COMMAND_IDENTITY_MAX_CHARS / 2
  return `${oneLine.slice(0, keep)}…${oneLine.slice(-keep)}`
}

/** Escape the `<` of upstream's harness tags, and of nothing else (OMP `escapeHarnessTags`). */
function escapeHarnessTags(text: string): string {
  return text.replace(/<(?=\s*\/?\s*(?:irc|system-[a-z][a-z-]*)(?![\w-]))/gi, '&lt;')
}
