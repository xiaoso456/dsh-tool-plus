/*
 * Ported from oh-my-pi (packages/agent/src/compaction/utils.ts and
 * packages/snapcompact/src/snapcompact.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * The `<files>` block at the end of a summary: what the compacted part of the
 * session read and changed. It comes from the calls themselves, so no model can
 * forget one.
 * @module @xiaoso/dsh-tool-plus/compaction/core/file-list
 */

import { formatGroupedPaths } from '@oh-my-pi/pi-utils/path-tree'
import { splitPathAndSel } from '../../tools/omp/tools/path-utils.ts'

const MAX_FILES = 20
const URL_SCHEME = /[a-z][a-z0-9+.-]*:\/\//i

export interface FileCall {
  readonly name: string
  readonly arguments: Readonly<Record<string, unknown>>
}

/** The block, or an empty string when no call named a file. */
function renderFileList(calls: Iterable<FileCall>): string {
  const read = new Set<string>()
  const changed = new Set<string>()
  for (const { name, arguments: { path } } of calls) {
    if (typeof path !== 'string' || path === '' || URL_SCHEME.test(path)) continue
    if (name === 'read') read.add(splitPathAndSel(path).path)
    else if (name === 'write' || name === 'edit') changed.add(path)
  }
  const all = [...new Set([...read, ...changed])].sort()
  if (all.length === 0) return ''
  const mark = (path: string): string => changed.has(path) ? read.has(path) ? 'RW' : 'Write' : 'Read'
  const shown = formatGroupedPaths(all.slice(0, MAX_FILES), path => ` (${mark(path)})`)
  return `<files>\n${shown}${all.length > MAX_FILES ? `\n[…${all.length - MAX_FILES} files elided…]` : ''}\n</files>`
}

/** Put the block at the end of a summary, in place of one the summary may already have. */
export function withFileList(summary: string, calls: Iterable<FileCall>): string {
  const body = summary.replace(/<files>[\s\S]*?<\/files>\s*/g, '').trimEnd()
  return [body, renderFileList(calls)].filter(part => part !== '').join('\n\n')
}
