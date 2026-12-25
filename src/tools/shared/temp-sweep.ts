/**
 * Clearing what earlier runs left in the plugin's own temp directories.
 *
 * A host that is killed never gets to remove its files, so every start removes
 * those nobody has touched for a day. Best effort throughout: a file another
 * program holds open stays until the next start.
 *
 * @module @xiaoso/dsh-tool-plus/shared/temp-sweep
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

const STALE_MS = 24 * 60 * 60 * 1000

function isStale(file: string): boolean {
  return Date.now() - fs.statSync(file).mtimeMs > STALE_MS
}

/** Remove one file if it is stale. */
export function sweepStaleFile(file: string): void {
  try {
    if (isStale(file)) fs.unlinkSync(file)
  } catch { /* gone already, or in use */ }
}

/**
 * Remove the stale files below `root`, and the directories they leave empty.
 * An empty directory has to be stale as well: a session may have been given it
 * a moment ago. `root` itself stays.
 */
export function sweepStaleTree(root: string): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name)
    if (!entry.isDirectory()) {
      sweepStaleFile(full)
      continue
    }
    sweepStaleTree(full)
    try {
      if (isStale(full)) fs.rmdirSync(full)
    } catch { /* not empty, or in use */ }
  }
}
