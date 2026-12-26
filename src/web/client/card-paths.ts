/**
 * How a card shows a path, and which path its link hands to the host.
 *
 * Display only: what the model wrote and what it was told stay as they are. A
 * path no rule here recognizes is shown as given; one the host could not open
 * gets no link.
 * @module @xiaoso/dsh-tool-plus/web/client/card-paths
 */

import { windowsDriveAliasPath } from '../../tools/shared/windows-drive-alias.ts'

/** A Windows drive or UNC path, in either slash style. */
const WINDOWS_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\)/

/** The workspace root is the only thing that tells a card the host's platform. */
function onWindows(cwd: string | undefined): boolean {
  return cwd !== undefined && WINDOWS_PATH.test(cwd)
}

/** One slash style for every Windows path; the engine and the model each use their own. */
function slashed(path: string): string {
  return WINDOWS_PATH.test(path) ? path.replace(/\\/g, '/') : path
}

/** `path` with a drive alias undone. Without a known Windows workspace, `/d/x` may be a real path and stays. */
function withDrive(path: string, cwd: string | undefined): string {
  return slashed((onWindows(cwd) ? windowsDriveAliasPath(path) : undefined) ?? path)
}

/** The part of `path` below `root`, or `null`; `path` is already slash-separated. */
function below(path: string, root: string | undefined): string | null {
  if (root === undefined || root === '') return null
  const prefix = `${slashed(root).replace(/\/+$/, '')}/`
  // Windows names are case-insensitive, and a drive letter comes in both cases.
  const same = WINDOWS_PATH.test(root)
    ? path.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase()
    : path.startsWith(prefix)
  return same && path.length > prefix.length ? path.slice(prefix.length) : null
}

/**
 * Shorten an absolute path so a summary stays readable in a narrow row.
 * @param path - the path to display.
 * @param cwd - the session workspace root, when known.
 * @param home - the host account's home directory, when known.
 * @returns the path relative to `cwd`, or below `~`, or itself.
 */
export function displayPath(path: string, cwd: string | undefined, home?: string | undefined): string {
  const shown = withDrive(path, cwd)
  const inHome = below(shown, home)
  return below(shown, cwd) ?? (inHome === null ? shown : `~/${inHome}`)
}

/**
 * {@link displayPath} for an argument that may list several paths, separated by
 * `;` as the search tools take them. Each is shortened on its own: in one pass
 * only the first would lose the workspace prefix.
 */
export function displayPathList(list: string, cwd: string | undefined, home?: string | undefined): string {
  if (!list.includes(';')) return displayPath(list, cwd, home)
  return list.split(';').map(entry => displayPath(entry.trim(), cwd, home)).join('; ')
}

/**
 * The file as the host's viewer can find it, or `null` when it could not.
 *
 * It joins anything not absolute to the workspace and knows none of the shell's
 * spellings, so `~/a` and, on Windows, `/tmp/a` would open a wrong or missing
 * file. Results name the real file; this is for what only the call says.
 * @param path - the path a link would open.
 * @param cwd - the session workspace root, when known.
 * @returns the path to hand to the host, or `null` for no link.
 */
export function openablePath(path: string, cwd: string | undefined): string | null {
  if (path === '' || /^~(?:[\\/]|$)/.test(path) || /^[a-zA-Z][a-zA-Z0-9+.-]+:\/\//.test(path)) return null
  const native = withDrive(path, cwd)
  return native.startsWith('/') && onWindows(cwd) ? null : native
}
