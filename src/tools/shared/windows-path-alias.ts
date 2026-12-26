/**
 * The shell's Windows spellings as native paths: `/d/x`, `/mnt/d/x`, `/tmp/x`.
 *
 * Everything in Node that opens a path the shell also understands goes through
 * here, so both mean the same file. Any other path, and any path on another
 * system, comes back unchanged.
 */
import { windowsDriveAliasPath } from './windows-drive-alias.ts'
import { normalizeWindowsUnixTmpPath, type WindowsUnixTmpPathOptions } from './windows-tmp-path.ts'

export function normalizeWindowsPathAlias(filePath: string, options: WindowsUnixTmpPathOptions = {}): string {
  if ((options.platform ?? process.platform) !== 'win32') return filePath
  return windowsDriveAliasPath(filePath) ?? normalizeWindowsUnixTmpPath(filePath, options)
}
