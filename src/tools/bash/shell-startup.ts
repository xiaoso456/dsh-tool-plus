/**
 * What a new shell starts with: the user's own rc, then what this plugin adds.
 *
 * Each addition is a module of its own that renders shell lines; which of them
 * apply, and which wins over which, is decided here and nowhere else. The
 * executor only runs commands in the shell that comes out of it.
 *
 * The Command Panel lists the functions it finds in a shell as the user's own, so
 * an addition that defines one must be known to `command-catalog.ts` as well.
 * @module @xiaoso/dsh-tool-plus/bash/shell-startup
 */

import { commandOverridesSnippet } from './command-config.ts'
import { doubleSlashSnippet } from './double-slash.ts'
import { dshCmdsFallbackSnippet } from './dsh-cmds.ts'
import { initScriptSetup } from './init-script.ts'
import { rmSafeFunction } from './rm-safe.ts'
import { getOrCreateSnapshot } from './shell-snapshot.ts'

/** The settings that shape a new shell. */
export interface ShellStartupOptions {
  /** Capture the user's rc file, where the host shell is a bash (default true). */
  snapshotEnabled?: boolean
  /** Source the bash init script (default false). */
  initScriptEnabled?: boolean
  /** Redefine `rm` to move into the system trash (default false). */
  rmSafe?: boolean
}

export interface ShellStartup {
  /** The file the shell sources; null when there is nothing to source or it could not be written. */
  snapshotPath: string | null
  /** Session environment: the host shell's own plus what the additions read. */
  env: Record<string, string>
  /** `rm` was to be recoverable and is not: losing the file must not fail a command, but the user has to know. */
  rmSafeInjectionFailed: boolean
}

function isBash(shell: string): boolean {
  return (shell.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase().includes('bash')
}

/**
 * @param shell - the host shell whose rc is captured.
 * @param env - the environment that comes with it.
 */
export async function shellStartup(
  shell: string,
  env: Record<string, string>,
  options: ShellStartupOptions = {},
): Promise<ShellStartup> {
  const rmSafe = options.rmSafe === true
  // Off yields neither a line nor an environment, so switching it off cannot leave a changed PATH behind.
  const init = initScriptSetup(options.initScriptEnabled === true)
  // Later lines win.
  const additions = [
    // Before anything the user wrote, so their own `cmd` replaces it.
    doubleSlashSnippet(),
    init.sourceLine,
    // Only where nothing on this machine provides the command.
    dshCmdsFallbackSnippet(),
    // The Command Panel's choices.
    commandOverridesSnippet(),
    rmSafe ? rmSafeFunction() : undefined,
  ].filter(line => line !== undefined)
  const captureUserRc = isBash(shell) && options.snapshotEnabled !== false
  const snapshotPath = captureUserRc || additions.length > 0
    ? await getOrCreateSnapshot(shell, env, { captureUserRc, additions })
    : null
  return { snapshotPath, env: { ...env, ...init.env }, rmSafeInjectionFailed: rmSafe && snapshotPath === null }
}
