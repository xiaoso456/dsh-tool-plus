/**
 * Token counts with oh-my-pi's native tokenizer.
 *
 * Upstream's own `Tokenizer` prices replayed reasoning and images per provider,
 * which takes its model catalogue. This one counts the text.
 * @module @xiaoso/dsh-tool-plus/compaction/core/tokens
 */

import { countTokens } from '@oh-my-pi/pi-natives'
import type { AgentMessage, Tokenizer } from './upstream.ts'

/** What the common providers charge for a large image. */
const IMAGE_TOKENS = 1_600

function measure(message: AgentMessage): number {
  if (!('content' in message)) return 0
  if (typeof message.content === 'string') return countTokens(message.content)
  let images = 0
  const texts: string[] = []
  for (const block of message.content) {
    switch (block.type) {
      case 'text': texts.push(block.text); break
      case 'thinking': texts.push(block.thinking); break
      case 'toolCall': texts.push(block.name, JSON.stringify(block.arguments)); break
      case 'image': images += 1; break
      default:
    }
  }
  return countTokens(texts) + images * IMAGE_TOKENS
}

/** Messages are counted once; replacing the content of one makes it count again. */
const counted = new WeakMap<AgentMessage, { readonly content: unknown; readonly tokens: number }>()

export function countMessage(message: AgentMessage): number {
  const content: unknown = 'content' in message ? message.content : undefined
  const known = counted.get(message)
  if (known !== undefined && known.content === content) return known.tokens
  const tokens = measure(message)
  counted.set(message, { content, tokens })
  return tokens
}

export function countMessages(messages: readonly AgentMessage[]): number {
  return messages.reduce((total, message) => total + countMessage(message), 0)
}

export function countText(text: string): number {
  return countTokens(text)
}

/** The two functions upstream's pruning and shaking call. */
export const tokenizer = { countTokens, countMessage } as unknown as Tokenizer
