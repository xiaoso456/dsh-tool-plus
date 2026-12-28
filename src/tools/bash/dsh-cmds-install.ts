/**
 * Putting the bundled commands (`dsh-cmds.ts`) where every program finds them:
 * one directory, last on a shell's `$PATH`. Being last is the whole rule of
 * precedence, so whatever the user has installed answers first, and scripts,
 * `xargs` or `find -exec` get the commands as well, which a shell function
 * never reaches.
 *
 * The directory holds one hard link to the program per command name: the
 * program tells by its own name which command it is. A package cannot ship hard
 * links, so they are made here; and they are made inside the package, so every
 * installation of the plugin has its own, and they go when the package goes.
 * @module @xiaoso/dsh-tool-plus/bash/dsh-cmds-install
 */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'
import type { BundledCommandsStatusValue } from '../../rpc/runtime-status.ts'
import { runtimeLogger } from '../shared/logger.ts'
import { findOnPath } from '../shared/which.ts'
import { DSH_CMDS_COMMANDS, resolveDshCmdsBinary, shippedDshCmds } from './dsh-cmds.ts'
import { quoteShellArg } from './shell-quote.ts'

const windows = process.platform === 'win32'

/** Where the commands of `program` are. */
export function commandsDirOf(program: string): string {
  return path.join(path.dirname(program), 'commands')
}

function commandFile(dir: string, name: string): string {
  return path.join(dir, windows ? `${name}.exe` : name)
}

/** Whether `file` is a link to `program`, or a copy no older than it. */
async function isCurrent(file: string, program: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([file, program].map(each => fs.promises.stat(each, { bigint: true }))) as [fs.BigIntStats, fs.BigIntStats]
    return (a.ino === b.ino && a.dev === b.dev) || (a.size === b.size && a.mtimeMs >= b.mtimeMs)
  } catch {
    return false
  }
}

/** Link `file` to `program`, in one step: another DSH may be doing the same, or running the old one. */
async function link(program: string, file: string): Promise<void> {
  const fresh = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
  try {
    // Some file systems have no hard links.
    await fs.promises.link(program, fresh).catch(() => fs.promises.copyFile(program, fresh))
    await fs.promises.rename(fresh, file)
  } catch (error) {
    if (!await isCurrent(file, program)) throw error
  } finally {
    // Also after a rename that went well: POSIX has it do nothing when both names are links to the same file already.
    await fs.promises.rm(fresh, { force: true })
  }
}

/** Make every command of `program` available in its directory; those that are there already are left alone. */
export async function installCommands(program: string): Promise<string> {
  const dir = commandsDirOf(program)
  await fs.promises.mkdir(dir, { recursive: true })
  await Promise.all(DSH_CMDS_COMMANDS.map(async (name) => {
    const file = commandFile(dir, name)
    if (!await isCurrent(file, program)) await link(program, file)
  }))
  return dir
}

/** The last installation of each program; what new shells go by. */
const installations = new Map<string, Promise<string | undefined>>()

function install(program: string): Promise<string | undefined> {
  const installation = installCommands(program).catch((error: unknown) => {
    runtimeLogger().warn('bundled commands not installed', { dir: commandsDirOf(program), error: String(error) })
    return undefined
  })
  installations.set(program, installation)
  return installation
}

/**
 * Install the commands, once per process: the plugin does so when it starts, and
 * a shell that comes earlier waits for it.
 * @returns their directory, or undefined when there is no program for this system or the directory cannot be written.
 */
export function ensureCommandsInstalled(): Promise<string | undefined> {
  const program = resolveDshCmdsBinary()
  if (program === undefined) return Promise.resolve(undefined)
  return installations.get(program) ?? install(program)
}

/** Whether a new shell finds a program called `name`: one the user has installed, or ours. */
export async function shellFinds(name: string): Promise<boolean> {
  if (findOnPath(name) !== undefined) return true
  return DSH_CMDS_COMMANDS.includes(name) && await ensureCommandsInstalled() !== undefined
}

/**
 * Shell lines that make the commands in `dir` available. They have to come after
 * everything that sets `$PATH`.
 *
 * Windows has a `tree` that is not Unix `tree`, and it comes first on `$PATH`.
 * So this one name also gets a function, which looks at what `$PATH` has when it is called.
 */
export function commandsPathSnippet(dir: string, platform: NodeJS.Platform = process.platform): string {
  const win32 = platform === 'win32'
  const shellDir = win32 ? dir.replace(/\\/g, '/') : dir
  const append = `export PATH="\${PATH}"${quoteShellArg(`${win32 ? ';' : ':'}${shellDir}`)}`
  if (!win32) return append
  return [
    append,
    // Not `tree() {`: with an alias of that name it does not parse.
    'declare -F tree >/dev/null || function tree {',
    '  local __dsh_tree; __dsh_tree=$(type -P tree); __dsh_tree=${__dsh_tree//\\\\//}',
    `  case \${__dsh_tree,,} in ""|*/system32/tree|*/system32/tree.com) ${quoteShellArg(`${shellDir}/tree.exe`)} "$@" ;; *) "$__dsh_tree" "$@" ;; esac`,
    '}',
  ].join('\n')
}

const PROBE_TIMEOUT_MS = 10_000

/** Whether the commands in `dir` start. They are one program, so one of them speaks for all. */
async function commandsRun(dir: string): Promise<boolean> {
  try {
    await promisify(execFile)(commandFile(dir, 'rev'), ['--version'], { timeout: PROBE_TIMEOUT_MS, windowsHide: true })
    return true
  } catch (error) {
    runtimeLogger().warn('bundled commands do not run', { dir, error: String(error) })
    return false
  }
}

/**
 * Whether shells have the commands, tried out. Checking puts back what is
 * missing, so it is also how the user repairs them; new shells then have them.
 */
export async function bundledCommandsStatus(
  { program, shipped, version } = { program: resolveDshCmdsBinary(), ...shippedDshCmds() },
): Promise<BundledCommandsStatusValue> {
  if (program === undefined) {
    if (version === undefined) return { status: 'failed', reason: 'package-missing' }
    return { status: 'failed', reason: shipped === undefined ? 'binary-missing' : 'not-loaded' }
  }
  if (!fs.existsSync(program)) return { status: 'failed', reason: 'binary-missing' }
  const dir = await install(program)
  if (dir === undefined) return { status: 'failed', reason: 'not-installed', dir: commandsDirOf(program) }
  if (!await commandsRun(dir)) return { status: 'failed', reason: 'not-runnable' }
  return { status: 'active', version: program === shipped && version !== undefined ? version : 'local' }
}
