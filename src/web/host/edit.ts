/**
 * `edit` tool card: project the engine's already-computed diff into the
 * `{kind:'edit'}` meta this plugin's browser half consumes, at no extra I/O.
 *
 * The engine numbers every row (`<sign><line>|<content>`). The card draws its
 * own gutter, so the number is dropped here; everything after the pipe is kept
 * byte for byte. An empty or unparseable diff projects to `null`: the host
 * rejects non-lossless metadata and would turn a successful call into an error.
 *
 * Zero-dependency by design: the Node half imports it from `presentationMeta`,
 * the browser half never does.
 * @module @xiaoso/dsh-tool-plus/web/host/edit
 */
import { EDIT_META_MAX_BYTES, capTail } from '../contract.ts'
import type { CardDiffHunk, EditCardMeta } from '../contract.ts'

/** What the projection needs to know about one changed file. */
export interface EditedFileDiff {
  path: string
  /** The engine's numbered diff. */
  diff: string
  /** The file was moved here. */
  moved: boolean
}

/** One hunk of a numbered diff, gutter stripped. */
export interface ParsedDiffHunk {
  /** Removed rows plus context rows, in diff order. */
  oldLines: string[]
  /** Added rows plus context rows, in diff order. */
  newLines: string[]
}

const NUMBERED_ROW = /^([+\- ])(\d+)\|([\s\S]*)$/

/**
 * Split a numbered diff into display hunks.
 *
 * A hunk ends at any row without a number (header, gap marker) and at a break in
 * the line numbers after a change, which is how skipped context reads. Hunks
 * without a change are dropped: they would render as an empty diff.
 */
export function parseNumberedDiffHunks(diff: string): ParsedDiffHunk[] {
  const hunks: ParsedDiffHunk[] = []
  let hunk: ParsedDiffHunk = { oldLines: [], newLines: [] }
  let changed = false
  let nextOld: number | undefined
  let nextNew: number | undefined

  const flush = (): void => {
    if (changed) hunks.push(hunk)
    hunk = { oldLines: [], newLines: [] }
    changed = false
    nextOld = nextNew = undefined
  }

  for (const line of diff.split(/\r?\n/)) {
    const row = NUMBERED_ROW.exec(line)
    if (row === null) {
      flush()
      continue
    }
    const [, sign, digits, content = ''] = row
    const number = Number(digits)
    const inOld = sign !== '+'
    const inNew = sign !== '-'
    const jumps = (inOld && nextOld !== undefined && nextOld !== number) || (inNew && nextNew !== undefined && nextNew !== number)
    if (changed && jumps) flush()
    if (inOld) {
      hunk.oldLines.push(content)
      nextOld = number + 1
    }
    if (inNew) {
      hunk.newLines.push(content)
      nextNew = number + 1
    }
    changed ||= inOld !== inNew
  }
  flush()
  return hunks
}

/** One file's numbered diff as card hunks. */
export function projectHunks(file: EditedFileDiff): CardDiffHunk[] {
  return parseNumberedDiffHunks(file.diff).map(({ oldLines, newLines }) => ({
    path: file.path,
    oldText: file.moved || oldLines.length === 0 ? null : oldLines.join('\n'),
    newText: newLines.join('\n'),
  }))
}

/**
 * Card metadata for the changed files, or `null` when there is nothing to draw.
 *
 * A pure addition carries `oldText: null`, which the shipped diff card reads as
 * "new file"; a move is drawn the same way. Past {@link EDIT_META_MAX_BYTES}
 * trailing hunks are dropped, and a card that keeps none falls back to the
 * generic shell.
 */
export function projectEditCardMeta(files: readonly EditedFileDiff[]): EditCardMeta | null {
  const hunks = files.flatMap(projectHunks)
  const diffs = capTail(hunks, EDIT_META_MAX_BYTES, kept => ({ kind: 'edit', diffs: kept }))
  return diffs.length === 0 ? null : { kind: 'edit', diffs }
}
