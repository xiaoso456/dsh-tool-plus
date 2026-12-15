/*
 * Ported from oh-my-pi (https://github.com/can1357/oh-my-pi) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * DSH tool adapter for `bash`: tool registration, parameter validation,
 * per-session cwd tracking, foreground/background execution, and lifecycle
 * teardown.
 */
import * as fs from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool, TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import type { GenericCallView, TerminalCallView, ToolResult, ToolResultView } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent'
import type { JobHandle, JobHooks, JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { applyConfiguredTruncation } from '../../../config/truncate.ts'
import { TOOL_SECTION_ORDERS } from '../../../tool-section-orders.ts'
import { bashCardMeta } from '../../../web/host/bash.ts'
import { resolveToCwd } from '../../omp/tools/path-utils.ts'
import { normalizeWindowsUnixTmpPath } from '../../shared/windows-tmp-path.ts'
import { closeSessionWarmShells, startBashJob, type ManagedBashJob } from '../background.ts'
import { closeSessionShells, executeBash } from '../bash-executor.ts'
import { checkBashInterception, DEFAULT_BASH_INTERCEPTOR_RULES } from '../bash-interceptor.ts'
import { extractCdWorkdir } from '../cd-workdir.ts'
import { bashToolDescription } from '../description.ts'
import { defaultInitScriptPath } from '../init-script.ts'
import { runtimeLogger } from '../../shared/logger.ts'
import { parseExitStatus, renderBashResult } from '../render.ts'
import { cleanupSnapshots } from '../shell-snapshot.ts'
import { formatTimeoutClampNotice, timeoutDetails } from '../timeout-meta.ts'
import type { BashBackgroundOutput, BashForegroundOutput, BashToolArgs } from '../types.ts'
import { allocateSpillFile, saveOriginalText } from './spill.ts'

const ANONYMOUS_SESSION = 'anonymous'

function abortError(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

interface SessionState { cwd: string }
const sessionStates = new Map<string, SessionState>()

function sessionStateFor(sessionId: string, headerCwd: string | undefined): SessionState {
  let state = sessionStates.get(sessionId)
  if (state === undefined) {
    state = { cwd: headerCwd ?? process.cwd() }
    sessionStates.set(sessionId, state)
  }
  return state
}

function validateBashArgs(args: BashToolArgs): void {
  if (args.command.trim().length === 0) throw new Error('invalid command: expected a non-empty string')
  if (args.description !== undefined && typeof args.description !== 'string') {
    throw new Error('invalid description: expected a string when provided')
  }
  if (args.timeout !== undefined && (!Number.isFinite(args.timeout) || args.timeout < 0)) {
    throw new Error(`invalid timeout: expected a non-negative number of seconds, got ${JSON.stringify(args.timeout)}`)
  }
}

/** Trim a provided description; absent or blank both mean “no description”. */
function optionalDescription(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

function buildForeground(
  result: Awaited<ReturnType<typeof executeBash>>,
  wallTimeMs: number,
  timeoutMs: number | undefined,
  requestedTimeoutMs?: number,
): BashForegroundOutput {
  return {
    kind: 'foreground',
    exitCode: result.exitCode ?? null,
    timedOut: result.timedOut ?? false,
    aborted: false,
    ...timeoutDetails(timeoutMs, requestedTimeoutMs),
    wallTimeMs,
    ...result.workingDir !== undefined ? { workingDir: result.workingDir } : {},
    ...result.minimized !== undefined ? { minimized: result.minimized } : {},
    ...result.rmSafeInjectionFailed === true ? { rmSafeInjectionFailed: true } : {},
    output: {
      text: result.output,
      truncated: result.truncated,
      ...result.spillPath !== undefined ? { spillPath: result.spillPath } : {},
      ...result.originalOutputPath !== undefined ? { originalSpillPath: result.originalOutputPath } : {},
      totalLines: result.totalLines,
      totalBytes: result.totalBytes,
      outputLines: result.outputLines,
      outputBytes: result.outputBytes,
      ...result.elidedLines !== undefined ? { elidedLines: result.elidedLines } : {},
      ...result.elidedBytes !== undefined ? { elidedBytes: result.elidedBytes } : {},
    },
  }
}

/**
 * Text for an async hand-off. The deadline still governs the job, so a clamped
 * request is named here too — the start reply has no result value to render.
 */
function backgroundStartText(args: BashToolArgs, jobId: string, cfg: RuntimeConfig): string {
  const base = `Backgrounded as job ${jobId}; result will be delivered automatically when it finishes. Continue with other work — do not poll for it.`
  const requestedMs = args.timeout === undefined ? cfg.defaultTimeoutMs : Math.round(args.timeout * 1_000)
  if (requestedMs === 0) return base
  const effectiveMs = Math.max(1_000, Math.min(requestedMs, cfg.maxTimeoutMs))
  if (effectiveMs === requestedMs) return base
  return base + '\n[' + formatTimeoutClampNotice(requestedMs / 1000, effectiveMs / 1000) + ']'
}

function presentBashCall(args: BashToolArgs): GenericCallView | TerminalCallView {
  const description = optionalDescription(args.description)
  if (args.async === true) {
    return {
      card: 'generic',
      title: args.command,
      kind: 'execute',
      rawInput: args.command,
      content: [{ type: 'text', text: description ?? '' }],
    }
  }
  return {
    card: 'terminal',
    title: args.command,
    ...description !== undefined ? { description } : {},
    ...args.cwd !== undefined ? { cwd: args.cwd } : {},
  }
}

function presentBashResult(args: unknown, result: ToolResult): ToolResultView | undefined {
  const block = result.content.length === 1 ? result.content[0] : undefined
  if (block === undefined || block.type !== 'text') return undefined
  const raw = block.text
  const isBackground = typeof args === 'object' && args !== null && (args as { async?: unknown }).async === true
  if (isBackground || result.isError || raw.startsWith('Backgrounded as job')) {
    return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }] }
  }
  const { body, ...exit } = parseExitStatus(raw)
  return { card: 'terminal', output: body, ...exit }
}

/**
 * Install per-agent and plugin-wide teardown hooks for bash persistent shells,
 * warm shells, shell snapshots, and tracked session working directories.
 */
export function installBashLifecycle(ctx: Context): void {
  ctx.effect(
    () => () => {
      closeSessionShells('')
      closeSessionWarmShells()
      cleanupSnapshots()
      sessionStates.clear()
    },
    'bash-plus shell teardown',
  )
  ctx.on('agent/disposed', ({ agent }) => {
    closeSessionShells(agent.session.id)
    closeSessionWarmShells(agent.session.id)
    sessionStates.delete(agent.session.id)
  })
}

/**
 * Register the `bash` tool and its `tool:bash` system-prompt section for the
 * current config snapshot. Returns a single dispose callback for hot-reload.
 */
export function registerBash(ctx: Context, getConfig: () => RuntimeConfig): () => void {
  const cfg = getConfig()
  const disposeSection = ctx.systemPrompt.section({
    name: 'tool:bash',
    order: TOOL_SECTION_ORDERS.bash,
    text: 'MUST use specialized tool over shell equivalent:\n`bash`: real binaries/short fact pipelines (counts, frequencies, set differences, checksums), NEVER specialized-tool work or paging/moving/trimming fetchable bytes.',
  })

  const disposeTool = ctx.tools.register(defineTool({
    name: 'bash',
    description: bashToolDescription(cfg),
    parameters: {
      command: { type: 'string', required: true, description: 'The bash command to execute.' },
      description: {
        type: 'string',
        ...(cfg.bashDescriptionRequired ? { required: true } : {}),
        description: `${cfg.bashDescriptionRequired ? 'One-line' : 'Optional one-line'} description of what this command does in active voice, 5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; "git status" → "Show working tree status"; "npm install" → "Install package dependencies".`,
      },
      timeout: { type: 'number', description: 'Timeout in seconds; 0 disables the command deadline; nonzero values are clamped to the configured range.' },
      cwd: { type: 'string', description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against the session cwd.' },
      ...cfg.enableRunInBackground ? { async: { type: 'boolean' as const, description: 'Run the command as a background job and return its job id immediately (collect with job_output, stop with job_kill). The deadline still applies to background jobs; pass timeout: 0 to disable it for watchers and long-running jobs.' } } : {},
    },
    output: {
      schema: {
        oneOf: [
          { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', required: true, const: 'background' }, jobId: { type: 'string', required: true } } },
          { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', required: true, const: 'foreground' }, exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] }, timedOut: { type: 'boolean', required: true }, aborted: { type: 'boolean', required: true }, timeoutSeconds: { type: 'number' }, requestedTimeoutSeconds: { type: 'number' }, timeoutDisabled: { type: 'boolean' }, wallTimeMs: { type: 'number', required: true }, workingDir: { type: 'string' }, minimized: { type: 'object', additionalProperties: false, properties: { filter: { type: 'string', required: true }, inputBytes: { type: 'number', required: true }, outputBytes: { type: 'number', required: true } } }, output: { type: 'object', additionalProperties: false, required: true, properties: { text: { type: 'string', required: true }, truncated: { type: 'boolean', required: true }, spillPath: { type: 'string' }, originalSpillPath: { type: 'string' }, totalLines: { type: 'number' }, totalBytes: { type: 'number' }, outputLines: { type: 'number' }, outputBytes: { type: 'number' }, elidedLines: { type: 'number' }, elidedBytes: { type: 'number' } } } } },
        ],
      },
      render: (args, value) => [{ type: 'text', text: value.kind === 'background' ? backgroundStartText(args, value.jobId, getConfig()) : renderBashResult(value) }],
      presentationMeta: (_args: unknown, value: unknown) => bashCardMeta(value),
    },
    async execute(args: BashToolArgs, exec) {
      const liveCfg = getConfig()
      validateBashArgs(args)
      const sessionId = exec.agent?.session.id ?? ANONYMOUS_SESSION
      const state = sessionStateFor(sessionId, exec.agent?.session.header.cwd)
      let command = args.command
      let requestedCwd = args.cwd
      if (requestedCwd === undefined) {
        const cd = extractCdWorkdir(command)
        if (cd !== null) {
          requestedCwd = cd.workdir
          command = cd.command
        }
      }

      const baseCwd = normalizeWindowsUnixTmpPath(state.cwd)
      const commandCwd = requestedCwd === undefined ? baseCwd : resolveToCwd(requestedCwd, baseCwd)
      const cwdLabel = requestedCwd === undefined ? 'Session working directory' : 'Working directory'
      let cwdStat: fs.Stats
      try {
        cwdStat = await fs.promises.stat(commandCwd)
      } catch {
        if (requestedCwd === undefined) {
          throw new Error(
            `Session working directory does not exist: ${commandCwd}. `
            + 'It may have been deleted or renamed. Pass an absolute cwd, '
            + 'or start the command with `cd "<absolute path>" && ...`.',
          )
        }
        throw new Error(`Working directory does not exist: ${commandCwd}`)
      }
      if (!cwdStat.isDirectory()) throw new Error(`${cwdLabel} is not a directory: ${commandCwd}`)

      if (liveCfg.interceptorEnabled) {
        const availableTools = [...new Set(DEFAULT_BASH_INTERCEPTOR_RULES.map(rule => rule.tool))]
          .filter(tool => ctx.tools.get(tool, exec.agent) !== undefined)
        const interception = checkBashInterception(command, availableTools)
        if (interception.block) throw new Error(interception.message)
      }

      const requestedTimeoutMs = args.timeout === undefined ? liveCfg.defaultTimeoutMs : Math.round(args.timeout * 1_000)
      const timeoutDisabled = requestedTimeoutMs === 0 && (args.timeout === undefined || args.timeout === 0)
      const timeoutMs = timeoutDisabled ? 0 : Math.max(1_000, Math.min(requestedTimeoutMs, liveCfg.maxTimeoutMs))

      const shellEnv = ctx.get('shellEnv')
      if (shellEnv === undefined) {
        runtimeLogger().warn('bash: shellEnv unavailable, running without the managed DSH_* variables', { sessionId })
      }
      const env = shellEnv === undefined ? {} : shellEnv.collect(exec)
      const jobs = ctx.get('jobs')
      const owner = exec.agent?.id

      const backgroundSlotsAvailable = (): boolean => {
        if (jobs === undefined || liveCfg.maxBackgroundJobs <= 0) return true
        const live = jobs.list(owner).filter(j => j.status === 'running' || j.status === 'stopping').length
        return live < liveCfg.maxBackgroundJobs
      }

      const startManagedJob = (job?: JobHandle): ManagedBashJob =>
        startBashJob({
          sessionId,
          command,
          cwd: commandCwd,
          timeoutMs,
          requestedTimeoutMs,
          env,
          config: liveCfg,
          ...job !== undefined ? { job } : {},
          formatCompletion: (text, spillPath) => applyConfiguredTruncation(text, spillPath, liveCfg.outputTruncate),
        })

      const jobSpec = (run: (job: JobHandle) => JobHooks): JobSpec => ({
        kind: 'bash' as const,
        label: command,
        ...owner !== undefined ? { owner } : {},
        ...Number.isSafeInteger(liveCfg.outputMaxBytes) && liveCfg.outputMaxBytes > 0
          ? { outputLimitBytes: liveCfg.outputMaxBytes }
          : {},
        run,
      })

      const runForeground = async (): Promise<BashForegroundOutput> => {
        const startedAt = performance.now()
        const result = await executeBash(command, {
          cwd: commandCwd,
          timeout: timeoutMs,
          sessionKey: sessionId,
          env,
          signal: exec.signal,
          minimizerSettings: {
            enabled: liveCfg.minimizer.enabled,
            settingsPath: undefined,
            only: liveCfg.minimizer.only,
            except: liveCfg.minimizer.except,
            maxCaptureBytes: liveCfg.minimizer.maxCaptureBytes,
            sourceOutlineLevel: 'default',
            legacyFilters: undefined,
          },
          minimizerEnabled: liveCfg.minimizer.enabled,
          spillThreshold: liveCfg.outputSinkTailBytes,
          headBytes: liveCfg.outputSinkHeadBytes,
          useShellCommandWrapper: liveCfg.useShellCommandWrapper,
          snapshotEnabled: liveCfg.snapshotEnabled,
          initScriptEnabled: liveCfg.bashInitEnabled,
          initScriptPath: defaultInitScriptPath(),
          rmSafe: liveCfg.rmSafe,
          nonInteractiveEnv: liveCfg.nonInteractiveEnv,
          artifactPath: allocateSpillFile(),
          onMinimizedSave: (text) => saveOriginalText(text),
        })
        if (result.cancelled && exec.signal.aborted) throw abortError()
        if (result.workingDir !== undefined) state.cwd = result.workingDir
        return buildForeground(result, performance.now() - startedAt, timeoutMs, requestedTimeoutMs)
      }

      if (args.async === true) {
        if (!liveCfg.enableRunInBackground) {
          throw new Error('async is disabled for this deployment (enableRunInBackground: false)')
        }
        if (jobs === undefined) {
          throw new Error('background jobs unavailable: load @deepseek-ai/dsh-jobs and @deepseek-ai/dsh-tool-jobs')
        }
        if (!backgroundSlotsAvailable()) {
          throw new Error(`background jobs at capacity (maxBackgroundJobs: ${liveCfg.maxBackgroundJobs})`)
        }
        if (exec.signal.aborted) throw abortError()
        const id = jobs.start(jobSpec((job) => startManagedJob(job).hooks))
        return { kind: 'background', jobId: id } satisfies BashBackgroundOutput
      }

      if (liveCfg.autoBackgroundMs > 0 && jobs !== undefined && backgroundSlotsAvailable() && !exec.signal.aborted) {
        const autoBgWaitMs = Math.max(1, timeoutMs === 0 ? liveCfg.autoBackgroundMs : Math.min(liveCfg.autoBackgroundMs, timeoutMs - 1_000))
        let managed: ManagedBashJob
        let id: JobId
        try {
          id = jobs.start(jobSpec((job) => {
            managed = startManagedJob(job)
            return managed.hooks
          }))
        } catch {
          return runForeground()
        }

        let settled = false
        try {
          const view = await jobs.wait(id, autoBgWaitMs, owner, exec.signal)
          settled = view.status !== 'running' && view.status !== 'stopping'
        } catch {
          jobs.kill(id, owner, 'tool call aborted')
          await jobs.wait(id, Math.max(1_000, timeoutMs), owner)
          throw abortError()
        }
        if (!settled) return { kind: 'background', jobId: id } satisfies BashBackgroundOutput
        const value = await managed!.completion
        jobs.remove(id, owner)
        if (value.workingDir !== undefined) state.cwd = value.workingDir
        return value
      }

      return runForeground()
    },
    presentCall: presentBashCall,
    presentResult: presentBashResult,
  }))

  return () => {
    disposeTool()
    disposeSection()
  }
}
