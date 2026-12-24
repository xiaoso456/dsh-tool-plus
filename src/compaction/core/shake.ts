/*
 * Ported from oh-my-pi (packages/coding-agent/src/session/session-maintenance.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * `shake`: no model at all. Heavy old tool results give way to a short digest or
 * a one-line placeholder that says where the original is. Upstream decides which
 * and how; this file saves the originals and points at them.
 * @module @xiaoso/dsh-tool-plus/compaction/core/shake
 */

import { spillUrl } from '@oh-my-pi/pi-utils/spill-url'
import { renderOriginals } from './originals.ts'
import { tokenizer } from './tokens.ts'
import {
  applyShakeRegions, getReadToolPath, planProgressiveShake, SUPERSEDED_NOTICE,
  type SessionMessageEntry, type ShakeConfig, type ToolResultMessage,
} from './upstream.ts'

/** Stands for the file while upstream plans; its own numbered spill files do not exist here. */
const PLACEHOLDER_ID = 'tool-plus-originals'

export interface ShakeHost {
  /** Save the originals. Resolves to where they can be read, or undefined when they could not be saved. */
  keep(text: string): Promise<string | undefined>
  /** Whether a path is one of the files {@link keep} and the tools save. Shortening a read of one would only make another. */
  isKeptFile(path: string): boolean
}

/** An entry whose message can be changed without touching the original. */
export function editable(entry: SessionMessageEntry): SessionMessageEntry {
  return { ...entry, message: { ...entry.message } }
}

/** Entries of `after` whose message no longer holds what `before` did. */
export function changedEntries(before: readonly SessionMessageEntry[], after: readonly SessionMessageEntry[]): SessionMessageEntry[] {
  return after.filter(({ message }, index) => {
    const original = before[index]!.message
    return message.role === 'toolResult' && message.content !== (original as ToolResultMessage).content
  })
}

/** Whether a tool result already gave way in an earlier pass. */
export function isElided(text: string): boolean {
  return text === SUPERSEDED_NOTICE || /^\[shaken ~\d+ tokens(?: — recover: [^\n]+ \(region \d+\))?\]$/.test(text)
}

export interface ShakeResult {
  /** The entries that changed; empty when nothing was worth it. */
  readonly changed: readonly SessionMessageEntry[]
  readonly tokensFreed: number
}

export async function shakeToolResults(entries: readonly SessionMessageEntry[], config: ShakeConfig, host: ShakeHost): Promise<ShakeResult> {
  const shaken = entries.map(editable)
  const protectedTools = [...config.protectedTools, (context: Parameters<typeof getReadToolPath>[0]) => {
    const path = getReadToolPath(context)
    return path !== undefined && host.isKeptFile(path)
  }]
  const plan = (id: string | undefined) => planProgressiveShake(shaken, tokenizer, { ...config, protectedTools }, {
    // A plugin of this host may only put a tool result in place of another.
    toolResultsOnly: true,
    ...id === undefined ? {} : { artifactId: id },
  })

  const linked = plan(PLACEHOLDER_ID)
  if (linked.items.length === 0) return { changed: [], tokensFreed: 0 }
  const path = await host.keep(renderOriginals(linked.artifactRegions.map(({ label, tokens, originalText }) => ({ label, tokens, text: originalText }))))
  const { items, tokensFreed } = path === undefined ? plan(undefined) : linked
  applyShakeRegions(items.map(item => ({
    ...item,
    replacement: path === undefined ? item.replacement : item.replacement.replaceAll(spillUrl(PLACEHOLDER_ID), path),
  })))
  return { changed: changedEntries(entries, shaken), tokensFreed }
}
