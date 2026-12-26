/**
 * The one rule for how a shell spells a Windows drive: `/d/x` (Git Bash) and
 * `/mnt/d/x` (WSL) are `D:\x`.
 *
 * The file tools, the safe `rm` and the tool cards all follow it, so it imports
 * nothing: `rm` runs as its own small process and the cards run in a browser.
 * Whether the rule applies is the caller's to say, because only on Windows is
 * `/d/x` not a real path.
 */

/** The native path (backslashes, no trailing one), or `undefined` when `filePath` is not such a spelling. */
export function windowsDriveAliasPath(filePath: string): string | undefined {
  const alias = /^\/(?:mnt\/)?([a-z])(?:\/(.*))?$/is.exec(filePath)
  if (alias === null) return undefined
  const tail = (alias[2] ?? '').split('/').filter(Boolean).join('\\')
  return `${alias[1]!.toUpperCase()}:\\${tail}`
}
