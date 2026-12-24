/**
 * A DSH session as the ported compaction code sees one: the messages after the
 * last summary in oh-my-pi's form. An entry's id is the seq of its event, which
 * is how a change finds its way back.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/session-view
 */

import { isCompactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import type { ContentBlock, Message } from '@deepseek-ai/dsh-llm'
import { SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { narrowReadCardMeta } from '../../web/contract.ts'
import type { FileCall } from '../core/file-list.ts'
import { withoutIntroduction } from '../core/handoff.ts'
import { isElided } from '../core/shake.ts'
import { countMessages, countText } from '../core/tokens.ts'
import type { AgentMessage, SessionMessageEntry, ToolResultMessage } from '../core/upstream.ts'

export interface SessionView {
  /** Everything after the system prompt and the summary before it. */
  readonly entries: readonly SessionMessageEntry[]
  readonly messages: readonly AgentMessage[]
  /** The summary an earlier compaction left at the start of the conversation. */
  readonly previousSummary: string | undefined
  /** Where the conversation starts on the surface, the earlier summary included. */
  readonly start: SessionSeq | undefined
  /** System prompt and tools; no compaction can shrink them. */
  readonly fixedTokens: number
  /** The whole next request by our own count. */
  readonly storedTokens: number
  /** Prompt size the provider reported for the last answer since the earlier summary. */
  readonly billedPromptTokens: number | undefined
}

export function seqOf(entry: SessionMessageEntry): SessionSeq {
  return SessionSeq(Number(entry.id))
}

/** What the details of a tool result carry here. */
interface ResultDetails {
  /** Whether a read shows its whole file. */
  readonly complete: boolean
}

export function isCompleteRead({ details }: ToolResultMessage): boolean {
  return (details as ResultDetails | undefined)?.complete === true
}

/** A block the ported code only passes along. */
interface CarriedBlock {
  readonly type: string
  readonly carried: ContentBlock
}

function toBlock(block: ContentBlock): { type: 'text'; text: string } | CarriedBlock {
  return block.type === 'text' ? { type: 'text', text: block.text } : { type: block.type, carried: block }
}

/** Tool result content back in this host's form. */
export function toContent(message: ToolResultMessage): ContentBlock[] {
  return message.content.map(block => 'carried' in block ? (block as unknown as CarriedBlock).carried : { type: 'text', text: (block as { text: string }).text })
}

function parseArguments(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // The model wrote something that is not JSON; keep it readable.
  }
  return { arguments: text }
}

function checkpointText(content: readonly ContentBlock[]): string {
  return content.map(block => block.type === 'text' ? block.text : '').join('\n')
}

/** The summary alone, without what the official engine and a handoff put around it for the model. */
function summaryText(content: readonly ContentBlock[]): string {
  const text = checkpointText(content)
  return withoutIntroduction(/<compacted-summary>\n?([\s\S]*?)\n?<\/compacted-summary>/.exec(text)?.[1] ?? text)
}

function isWholeFile(meta: unknown, content: readonly ContentBlock[]): boolean {
  return content.some(block => block.type === 'image') || narrowReadCardMeta(meta)?.complete === true
}

/** One DSH message in upstream's form. Undefined for a role the model never sees as conversation. */
export function toAgentMessage(message: Message, timestamp: number, result: { toolName: string; meta?: unknown }): AgentMessage | undefined {
  const text = (): string => message.content.map(block => block.type === 'text' ? block.text : '').join('')
  switch (message.role) {
    case 'user':
      return {
        role: 'user', timestamp,
        content: isCompactCheckpointSource(message.source) ? summaryText(message.content) : message.content.map(toBlock) as never,
      }
    case 'system':
      return { role: 'developer', timestamp, content: text() }
    case 'tool':
      return {
        role: 'toolResult', timestamp,
        toolCallId: message.toolCallId, toolName: result.toolName, isError: message.isError === true,
        content: message.content.map(toBlock) as never,
        details: { complete: isWholeFile(result.meta, message.content) } satisfies ResultDetails,
        ...isElided(text()) ? { prunedAt: timestamp } : {},
      }
    case 'assistant':
      return {
        role: 'assistant', timestamp,
        content: message.content.map(block => {
          if (block.type === 'reasoning') return { type: 'thinking', thinking: block.text }
          if (block.type === 'tool-call') return { type: 'toolCall', id: block.id, name: block.name, arguments: parseArguments(block.arguments) }
          return toBlock(block)
        }),
      } as unknown as AgentMessage
    default:
      return undefined
  }
}

const converted = new WeakMap<SessionEvent, SessionMessageEntry>()

function entryOf(event: SessionEvent, message: Message, toolNames: ReadonlyMap<string, string>): SessionMessageEntry | undefined {
  const known = converted.get(event)
  if (known !== undefined) return known
  const agentMessage = toAgentMessage(message, event.time, {
    toolName: message.role === 'tool' ? toolNames.get(message.toolCallId) ?? '' : '',
    // The facts the tool reported are about its own result, not about a shortened one in its place.
    ...event.type === 'tool/result' && event.surfaceOp === 'append' ? { meta: event.data.meta } : {},
  })
  if (agentMessage === undefined) return undefined
  const entry: SessionMessageEntry = {
    type: 'message', id: String(event.seq), parentId: null, timestamp: new Date(event.time).toISOString(), message: agentMessage,
  }
  converted.set(event, entry)
  return entry
}

function eventAt(session: Session, seq: SessionSeq): SessionEvent {
  // oxlint-disable-next-line typescript/no-deprecated -- the official engine reads the log the same way; there is no successor yet.
  return session.eventAt(seq)!
}

export function viewSession(session: Session): SessionView {
  const surface = session.surface.nodes.flatMap(seq => {
    const event = eventAt(session, seq)
    const message = session.deriveEventMessage(event)
    return message === null ? [] : [{ event, message }]
  })
  const system = surface[0]?.message.role === 'system' ? surface.shift()!.message : undefined
  const start = surface[0]?.event.seq
  const first = surface[0]?.message
  const checkpoint = first?.role === 'user' && isCompactCheckpointSource(first.source) ? surface.shift() : undefined

  const toolNames = new Map<string, string>()
  const entries: SessionMessageEntry[] = []
  let billedPromptTokens: number | undefined
  for (const { event, message } of surface) {
    if (message.role === 'assistant') for (const block of message.content) if (block.type === 'tool-call') toolNames.set(block.id, block.name)
    const entry = entryOf(event, message, toolNames)
    if (entry !== undefined) entries.push(entry)
    // Answers that are older than the summary were given to a longer prompt.
    if (event.type !== 'assistant/message' || event.data.interrupted === true || event.seq < (checkpoint?.event.seq ?? 0)) continue
    const { inputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = event.data.usage ?? {}
    const prompt = inputTokens + cacheReadTokens + cacheWriteTokens
    if (prompt > 0) billedPromptTokens = prompt
  }

  const messages = entries.map(entry => entry.message)
  const previousSummary = checkpoint === undefined ? undefined : summaryText(checkpoint.message.content)
  const tools = session.requestHeader()?.tools ?? []
  const fixedTokens = countText(system === undefined ? '' : system.content.map(block => block.type === 'text' ? block.text : '').join(''))
    + (tools.length === 0 ? 0 : countText(JSON.stringify(tools)))
  return {
    entries, messages, previousSummary, start, fixedTokens, billedPromptTokens,
    storedTokens: fixedTokens + (checkpoint === undefined ? 0 : countText(checkpointText(checkpoint.message.content))) + countMessages(messages),
  }
}

/**
 * Every tool call the session made before `end`, compacted parts included, and
 * the calls a `run_code` program made. The log keeps them all.
 */
export function* callsBefore(session: Session, end: SessionSeq): Generator<FileCall> {
  for (let seq = 0; seq < end; seq += 1) {
    const event = eventAt(session, SessionSeq(seq))
    if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type === 'tool-call') yield { name: block.name, arguments: parseArguments(block.arguments) }
      }
    } else if ((event.type as string) === 'tool/ptc-dispatch') {
      // Declared by the PTC registry, which this package does not depend on.
      const { name, arguments: args } = event.data as unknown as { name: string; arguments: unknown }
      yield { name, arguments: typeof args === 'string' ? parseArguments(args) : (args ?? {}) as Record<string, unknown> }
    }
  }
}
