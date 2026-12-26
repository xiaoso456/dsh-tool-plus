/**
 * Command panel endpoints: enumerate, debug and write the per-command
 * overrides. The catalog logic lives in `tools/bash/command-catalog.ts` and the
 * file format in `command-config.ts`; this module narrows the payloads and owns
 * the one write.
 * @module @xiaoso/dsh-tool-plus/host/rpc/commands
 */

import * as fs from 'node:fs'
import type { RuntimeConfig } from '../../config/settings.ts'
import {
  COMMAND_APPLY_ENDPOINT,
  COMMAND_BROWSE_ENDPOINT,
  COMMAND_DEBUG_ENDPOINT,
  COMMAND_ENV_ENDPOINT,
  COMMAND_LIST_ENDPOINT,
  type CommandApplyPayload,
  type CommandApplyValue,
  type CommandBrowsePayload,
  type CommandDebugPayload,
  type CommandListValue,
} from '../../rpc/commands.ts'
import { debugCommand, inspectShellEnv, invalidateCommandCatalog, scanCommands } from '../../tools/bash/command-catalog.ts'
import { readCommandSettings, writeCommandSettings, type CommandSettings } from '../../tools/bash/command-config.ts'
import { cleanupSnapshots } from '../../tools/bash/shell-snapshot.ts'
import { browseDirectory } from '../command-browse.ts'
import { asRecord, RpcBadRequest, type RpcEndpoints } from './endpoints.ts'

function applyPayload(payload: unknown): CommandApplyPayload {
  const record = asRecord(payload) ?? {}
  const { name, mode } = record
  if (typeof name !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)) throw new RpcBadRequest('命令名无效')
  if (mode !== 'builtin' && mode !== 'system' && mode !== 'custom') throw new RpcBadRequest('来源无效')
  const path = typeof record.path === 'string' ? record.path : undefined
  if (mode === 'custom' && (path === undefined || path.trim().length === 0)) throw new RpcBadRequest('缺少程序路径')
  const args = Array.isArray(record.args)
    ? record.args.filter((arg): arg is string => typeof arg === 'string' && arg.length > 0)
    : undefined
  return { name, mode, ...(path === undefined ? {} : { path: path.trim() }), ...(args === undefined ? {} : { args }) }
}

/**
 * Apply one choice, persist it, and make the next shell pick it up.
 *
 * The write is a whole-file rewrite of the plugin's own data file (the
 * `bash-init.sh` precedent), not a profile patch: this is plugin state, not a
 * host setting. Snapshots are dropped so the very next shell sources the new
 * snippet instead of replaying a cached one.
 */
function applyChoice(payload: CommandApplyPayload): CommandApplyValue {
  const settings: CommandSettings = readCommandSettings()
  const next: CommandSettings = { commands: { ...settings.commands } }
  const previous = settings.commands[payload.name]
  if (payload.mode === 'builtin') {
    // Nothing to restore: the command never had an override. Answering "no
    // change" keeps the panel from rewriting the file and rescanning 1337
    // commands for a click that does nothing.
    if (previous === undefined) return { ok: true, changed: false }
    delete next.commands[payload.name]
  } else if (payload.mode === 'system') {
    if (previous !== undefined && previous.mode === 'system') return { ok: true, changed: false }
    next.commands[payload.name] = { mode: 'system' }
  } else {
    const target = payload.path as string
    let stat: fs.Stats
    try {
      stat = fs.statSync(target)
    } catch {
      return { ok: false, message: '文件不存在：' + target }
    }
    if (!stat.isFile()) return { ok: false, message: '不是文件：' + target }
    if (previous !== undefined && previous.mode === 'custom' && previous.path === target
      && JSON.stringify(previous.args ?? []) === JSON.stringify(payload.args ?? [])) {
      return { ok: true, changed: false }
    }
    next.commands[payload.name] = {
      mode: 'custom',
      path: target,
      ...(payload.args === undefined ? {} : { args: payload.args }),
    }
  }
  writeCommandSettings(next)
  invalidateCommandCatalog()
  cleanupSnapshots()
  return { ok: true, changed: true }
}

function debugPayload(payload: unknown): CommandDebugPayload {
  const record = asRecord(payload)
  const script = record?.script
  if (typeof script !== 'string' || script.trim().length === 0) throw new RpcBadRequest('请输入要执行的命令')
  if (record?.compareWith === undefined) return { script }
  const other = asRecord(record.compareWith)
  if (typeof other?.name !== 'string' || typeof other.path !== 'string') throw new RpcBadRequest('缺少要对比的命令')
  return { script, compareWith: { name: other.name, path: other.path } }
}

export function commandEndpoints(config: () => RuntimeConfig): RpcEndpoints {
  return {
    [COMMAND_LIST_ENDPOINT]: async (payload): Promise<CommandListValue> => {
      const { entries, counts, scanMs } = await scanCommands(config(), asRecord(payload)?.refresh === true)
      return { entries, counts, scanMs }
    },
    [COMMAND_DEBUG_ENDPOINT]: payload => debugCommand(config(), debugPayload(payload)),
    [COMMAND_ENV_ENDPOINT]: () => inspectShellEnv(config()),
    [COMMAND_BROWSE_ENDPOINT]: payload => browseDirectory((asRecord(payload) ?? {}) as CommandBrowsePayload),
    [COMMAND_APPLY_ENDPOINT]: payload => applyChoice(applyPayload(payload)),
  }
}
