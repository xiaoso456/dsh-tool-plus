/*
 * Ported from oh-my-pi (packages/agent/src/compaction/utils.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * Messages as transcript text, in upstream's model-independent layout.
 * @module @xiaoso/dsh-tool-plus/compaction/core/transcript
 */

import type { AgentMessage, ToolResultMessage } from './upstream.ts'

const BOUNDARY_TAG = /<\s*\/?\s*(?:conversation|previous-summary)\s*>/gi

/** Keep text from the conversation from closing or faking the tags a summary request is built with. */
export function escapeBoundaryTags(text: string): string {
  return text.replace(BOUNDARY_TAG, tag => `&lt;${tag.slice(1)}`)
}

export interface TranscriptOptions {
  readonly includeThinking: boolean
  /** Cap for one tool result, in characters. */
  readonly outputMaxChars: number
}

export function toolResultText({ content }: ToolResultMessage): string {
  return content.map(block => block.type === 'text' ? block.text : '').join('')
}

function firstChars(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n\n[... ${text.length - maxChars} more characters truncated]`
}

function plainText(content: string | readonly ({ readonly type: 'text'; readonly text: string } | { readonly type: string })[]): string {
  if (typeof content === 'string') return content
  return content.map(block => {
    if ('text' in block) return block.text
    // Text is all a transcript can carry; say what it leaves out.
    return block.type === 'image' ? '[image]' : ''
  }).join('')
}

function partsOf(message: AgentMessage, { includeThinking, outputMaxChars }: TranscriptOptions): string[] {
  switch (message.role) {
    case 'user': return [labelled('User', plainText(message.content))]
    // Upstream's plain layout has no label for text the harness put in.
    case 'developer': return [labelled('Context', plainText(message.content))]
    case 'toolResult': return [labelled('Tool Result', firstChars(toolResultText(message), outputMaxChars))]
    case 'assistant': {
      const thinking = message.content.flatMap(block => block.type === 'thinking' ? [block.thinking] : [])
      const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : [])
      const calls = message.content.flatMap(block => block.type === 'toolCall' ? [renderCall(block.name, block.arguments)] : [])
      return [
        labelled('Think', includeThinking ? thinking.join('\n') : ''),
        labelled('Assistant', text.join('\n')),
        labelled('Tool Call', calls.join('; ')),
      ]
    }
    default: return []
  }
}

function labelled(label: string, text: string): string {
  return text === '' ? '' : `[${label}]: ${text}`
}

function renderCall(name: string, args: Record<string, unknown>): string {
  return `${name}(${Object.entries(args).map(([key, value]) => `${key}=${JSON.stringify(value) ?? 'null'}`).join(', ')})`
}

/** The transcript as it goes between the tags of a summary request. */
export function renderTranscript(messages: readonly AgentMessage[], options: TranscriptOptions): string {
  return escapeBoundaryTags(messages.flatMap(message => partsOf(message, options)).filter(part => part !== '').join('\n\n'))
}
