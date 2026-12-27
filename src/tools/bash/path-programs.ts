/**
 * The programs a shell's `$PATH` offers.
 *
 * PATH may hold dozens of directories and thousands of files, and this runs in
 * the host's process. So the directories are read once, asynchronously, and
 * every question about a name is answered from what was read.
 * @module @xiaoso/dsh-tool-plus/bash/path-programs
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'

/** In the order a name is tried with them. */
const WIN32_EXEC_EXTS = ['.exe', '.cmd', '.bat', '.com'] as const

export interface PathPrograms {
  /** Every command name PATH adds, in PATH order. */
  readonly names: readonly string[]
  /** The program that answers to a name; undefined when PATH has none. */
  find: (name: string) => string | undefined
}

/** Split a shell `$PATH` string into host filesystem directories. */
export function splitPathEntries(pathValue: string, platform: NodeJS.Platform = process.platform): string[] {
  if (pathValue.length === 0) return []
  if (platform === 'win32') {
    const sep = pathValue.includes(';') ? ';' : ':'
    return pathValue
      .split(sep)
      .map((dir) => {
        const trimmed = dir.trim()
        // Convert MSYS/Git-Bash `/c/Windows/System32` entries to `C:\Windows\System32`.
        if (sep === ':' && /^\/[a-zA-Z](\/|$)/.test(trimmed)) {
          return `${trimmed[1]!.toUpperCase()}:${trimmed.slice(2).replace(/\//g, '\\')}`
        }
        return trimmed
      })
      .filter((dir) => dir.length > 0)
  }
  return pathValue.split(':').map(dir => dir.trim()).filter(dir => dir.length > 0)
}

/** The files of one directory that can be run. Windows tells by the name alone. */
async function runnableFiles(dir: string): Promise<string[]> {
  try {
    const entries = (await fs.readdir(dir, { withFileTypes: true })).filter(entry => !entry.isDirectory())
    if (process.platform === 'win32') return entries.map(entry => entry.name)
    const runnable = await Promise.all(entries.map(async ({ name }) => {
      const stat = await fs.stat(path.join(dir, name)).catch(() => undefined)
      return stat?.isFile() === true && (stat.mode & 0o111) !== 0
    }))
    return entries.filter((_, index) => runnable[index]).map(entry => entry.name)
  } catch {
    // PATH often names directories that are gone.
    return []
  }
}

/** Read the directories of a `$PATH`, in its order. */
export async function readPathPrograms(pathEntries: readonly string[]): Promise<PathPrograms> {
  const windows = process.platform === 'win32'
  const keyOf = (file: string): string => windows ? file.toLowerCase() : file
  const directories = await Promise.all([...new Set(pathEntries)].map(async (dir) => {
    const files = await runnableFiles(dir)
    return { dir, files: new Map(files.map(file => [keyOf(file), file])) }
  }))

  const names = new Set<string>()
  for (const { files } of directories) {
    for (const [key, file] of files) {
      const ext = windows ? WIN32_EXEC_EXTS.find(ext => key.endsWith(ext) && key !== ext) : ''
      if (ext !== undefined) names.add(file.slice(0, file.length - ext.length))
    }
  }
  return {
    names: [...names],
    find: (name) => {
      for (const { dir, files } of directories) {
        for (const ext of windows ? [...WIN32_EXEC_EXTS, ''] : ['']) {
          const file = files.get(keyOf(name + ext))
          if (file !== undefined) return path.join(dir, file)
        }
      }
      return undefined
    },
  }
}
