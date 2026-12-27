/**
 * Putting the bundled commands (`dsh-cmds.ts`) where every program finds them:
 * one directory of the plugin, last on a shell's `$PATH`. Being last is the
 * whole rule of precedence, so whatever the user has installed answers first,
 * and scripts, `xargs` or `find -exec` get the commands as well, which a shell
 * function never reaches.
 *
 * The directory holds the program once per command name, as hard links to one
 * file: the program tells by its own name which command it is.
 * @module @xiaoso/dsh-tool-plus/bash/dsh-cmds-install
 */

import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { BundledCommandsStatusValue } from '../../rpc/runtime-status.ts'
import { runtimeLogger } from '../shared/logger.ts'
import { stateDir } from './command-config.ts'
import { DSH_CMDS_COMMANDS, resolveDshCmdsBinary, shippedDshCmds } from './dsh-cmds.ts'
import { quoteShellArg } from './shell-quote.ts'

const windows = process.platform === 'win32'

/** The one directory, whatever the version: an update replaces the files in it. */
export function bundledCommandsDir(): string {
  return path.join(stateDir(), 'bin')
}

function commandFile(dir: string, name: string): string {
  return path.join(dir, windows ? `${name}.exe` : name)
}

async function isSameProgram(file: string, program: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([fs.promises.stat(file, { bigint: true }), fs.promises.stat(program, { bigint: true })])
    if (a.ino === b.ino && a.dev === b.dev) return true
    if (a.size !== b.size) return false
    const [left, right] = await Promise.all([fs.promises.readFile(file), fs.promises.readFile(program)])
    return left.equals(right)
  } catch {
    return false
  }
}

/**
 * Put a file in place in one step, because another DSH may be doing the same or
 * running the old one. Where a running program cannot be replaced, the old one
 * stays until the next start.
 */
async function replaceFile(file: string, create: (target: string) => Promise<void>): Promise<void> {
  const fresh = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
  try {
    await create(fresh)
    await fs.promises.rename(fresh, file)
  } catch (error) {
    await fs.promises.rm(fresh, { force: true })
    if (!fs.existsSync(file)) throw error
    runtimeLogger().warn('bundled command not updated', { file, error: String(error) })
  }
}

/** Fill `dir` with `program` under each command name; files that are right already are left alone. */
export async function installCommands(program: string, dir: string): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true })
  const [first, ...others] = DSH_CMDS_COMMANDS.map(name => commandFile(dir, name))
  const copy = async (target: string): Promise<void> => {
    await fs.promises.copyFile(program, target)
    await fs.promises.chmod(target, 0o755)
  }
  if (!await isSameProgram(first!, program)) await replaceFile(first!, copy)
  await Promise.all(others.map(async (file) => {
    if (await isSameProgram(file, first!)) return
    // Some file systems have no hard links.
    await replaceFile(file, target => fs.promises.link(first!, target).catch(() => copy(target)))
  }))
}

/** One installation per process and place, begun when the plugin starts. */
const installations = new Map<string, Promise<string | undefined>>()

/** @returns the filled directory, or undefined when there is no program for this system or it cannot be written. */
export function ensureCommandsInstalled(): Promise<string | undefined> {
  const program = resolveDshCmdsBinary()
  if (program === undefined) return Promise.resolve(undefined)
  const dir = bundledCommandsDir()
  const key = JSON.stringify([program, dir])
  const known = installations.get(key)
  if (known !== undefined) return known
  const installation = installCommands(program, dir).then(() => dir, (error: unknown) => {
    runtimeLogger().warn('bundled commands not installed', { dir, error: String(error) })
    return undefined
  })
  installations.set(key, installation)
  return installation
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

/** Decide the status from what shells use and what is installed. */
export function bundledCommandsStatusFromFacts(facts: {
  /** The program behind the commands, undefined when none was found. */
  inUse: string | undefined
  /** Whether every command is in its place. */
  installed: boolean
  /** The package's program for this system, undefined when it is not there. */
  shipped: string | undefined
  /** Installed version of the package, undefined when it is not installed. */
  version: string | undefined
}): BundledCommandsStatusValue {
  const { inUse, installed, shipped, version } = facts
  if (inUse !== undefined) {
    if (!installed) return { status: 'failed', reason: 'not-installed' }
    return { status: 'active', version: inUse === shipped && version !== undefined ? version : 'local' }
  }
  if (version === undefined) return { status: 'failed', reason: 'package-missing' }
  return { status: 'failed', reason: shipped === undefined ? 'binary-missing' : 'not-loaded' }
}

/** What shells of this process get. */
export async function bundledCommandsStatus(): Promise<BundledCommandsStatusValue> {
  const dir = await ensureCommandsInstalled()
  return bundledCommandsStatusFromFacts({
    inUse: resolveDshCmdsBinary(),
    // Looked at each time: antivirus software may have removed them since.
    installed: dir !== undefined && DSH_CMDS_COMMANDS.every(name => fs.existsSync(commandFile(dir, name))),
    ...shippedDshCmds(),
  })
}
