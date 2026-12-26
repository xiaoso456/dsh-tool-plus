/**
 * Bash init-script endpoints: read, save, reset and 试运行.
 *
 * The script rides the shell snapshot (see `tools/bash/init-script.ts`); these
 * endpoints keep the settings dialog honest by writing the exact bytes a shell
 * would source and by running a real shell that sources them.
 * @module @xiaoso/dsh-tool-plus/host/rpc/bash-init
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  BASH_INIT_RESET_ENDPOINT,
  BASH_INIT_SAVE_ENDPOINT,
  BASH_INIT_STATUS_ENDPOINT,
  BASH_INIT_TEST_ENDPOINT,
  type BashInitStatusValue,
  type BashInitTestValue,
} from '../../rpc/bash-init.ts'
import { executeBash } from '../../tools/bash/bash-executor.ts'
import { defaultInitScriptPath, initLogPath, initScriptEnv, readInitScript } from '../../tools/bash/init-script.ts'
import { quoteShellArg } from '../../tools/bash/shell-quote.ts'
import { asRecord, RpcBadRequest, type RpcEndpoints } from './endpoints.ts'

/** Cap on one script: far above any realistic init script. */
const MAX_SCRIPT_BYTES = 256 * 1024

/** How much of the shell's init log the status row surfaces. */
const MAX_LOG_TAIL = 2_000

/** Tail of the shell's init log, when the file exists and is non-empty. */
function readLogTail(): string | undefined {
  try {
    return fs.readFileSync(initLogPath(), 'utf8').trim().slice(-MAX_LOG_TAIL) || undefined
  } catch {
    return undefined
  }
}

/** Atomically write the user copy (temp file + rename), private mode. */
function writeScript(scriptPath: string, content: string): void {
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true, mode: 0o700 })
  const temp = `${scriptPath}.tmp-${process.pid}`
  fs.writeFileSync(temp, content, { mode: 0o600 })
  fs.renameSync(temp, scriptPath)
}

function scriptContent(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_SCRIPT_BYTES) {
    throw new RpcBadRequest('content must be a string under 256 KiB')
  }
  return value
}

/**
 * 试运行 = 原样执行这段脚本（source），把它的输出交回去，不附加任何探针。
 * initScriptEnabled 关掉，免得同一份脚本在建 shell 时再跑一次（那次输出会被丢弃）；
 * 脚本要读的环境变量因此要自己带上，否则 Windows 那几段会被跳过。
 */
async function runScript(content: string): Promise<BashInitTestValue> {
  const started = Date.now()
  const tempPath = path.join(os.tmpdir(), `tool-plus-init-test-${process.pid}-${started}.sh`)
  try {
    fs.writeFileSync(tempPath, content, { mode: 0o600 })
    const result = await executeBash(`source ${quoteShellArg(tempPath)}`, {
      cwd: os.homedir(),
      env: initScriptEnv(),
      timeout: 15_000,
      initScriptEnabled: false,
      snapshotEnabled: false,
    })
    return { exitCode: result.exitCode, output: result.output, timedOut: result.timedOut === true, durationMs: Date.now() - started }
  } finally {
    fs.rmSync(tempPath, { force: true })
  }
}

/** Save and reset answer with the state after the change, so the dialog needs one round trip. */
export function bashInitEndpoints(enabled: () => boolean): RpcEndpoints {
  const status = (): BashInitStatusValue => {
    const { error, ...script } = readInitScript(process.env, enabled())
    return { ...script, lastError: error ?? readLogTail() }
  }
  /** The recorded errors belong to the script being replaced. */
  const afterChange = (): BashInitStatusValue => {
    fs.rmSync(initLogPath(), { force: true })
    return status()
  }
  return {
    [BASH_INIT_STATUS_ENDPOINT]: status,
    [BASH_INIT_SAVE_ENDPOINT]: (payload) => {
      writeScript(defaultInitScriptPath(process.env), scriptContent(asRecord(payload)?.content))
      return afterChange()
    },
    [BASH_INIT_RESET_ENDPOINT]: () => {
      fs.rmSync(defaultInitScriptPath(process.env), { force: true })
      return afterChange()
    },
    [BASH_INIT_TEST_ENDPOINT]: (payload) => {
      const content = asRecord(payload)?.content
      return runScript(content === undefined ? readInitScript(process.env).content : scriptContent(content))
    },
  }
}
