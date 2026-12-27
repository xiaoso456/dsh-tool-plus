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
import type { JobHandle, JobHooks, JobId, JobSpec, JobView } from '@deepseek-ai/dsh-jobs'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { descriptionPrompt } from '../../../config/bash-description-prompt.ts'
import type { RuntimeConfig } from '../../../config/settings.ts'
import { TOOL_SECTION_ORDERS } from '../../../tool-section-orders.ts'
import { bashCardMeta } from '../../../web/host/bash.ts'
import { resolveToCwd } from '../../omp/tools/path-utils.ts'
import { normalizeWindowsUnixTmpPath } from '../../shared/windows-tmp-path.ts'
import { startBashJob, type ManagedBashJob } from '../background.ts'
import { closeSessionShells } from '../bash-executor.ts'
import { checkBashInterception, DEFAULT_BASH_INTERCEPTOR_RULES } from '../bash-interceptor.ts'
import { extractCdWorkdir } from '../cd-workdir.ts'
import { asyncParameterDescription, bashToolDescription, timeoutParameterDescription } from '../description.ts'
import { runtimeLogger } from '../../shared/logger.ts'
import { openNotifyChannel } from '../notify-messages.ts'
import { CallNotify } from '../notify.ts'
import { isBackgroundStart, parseExitStatus, renderBackgroundStart, renderBashResult } from '../render.ts'
import { runBash } from '../run.ts'
import { openRunningCall, type RunningCall } from '../running-calls.ts'
import { SessionDirectory } from '../session-directory.ts'
import { cleanupSnapshots } from '../shell-snapshot.ts'
import { foregroundWindowMs, resolveDeadline, timeoutDetails } from '../timeout-meta.ts'
import type { BashBackgroundOutput, BashForegroundOutput, BashToolArgs } from '../types.ts'

const ANONYMOUS_SESSION = 'anonymous'

/** How long a call the user stopped may take to end before it is left to the job list. */
const STOP_GRACE_MS = 10_000

function abortError(): HarnessError {
  const error = new HarnessError('tool call aborted', TOOL_ABORTED)
  error.name = 'AbortError'
  return error
}

const sessionDirectories = new Map<string, SessionDirectory>()

function sessionDirectoryFor(sessionId: string, headerCwd: string | undefined): SessionDirectory {
  let directory = sessionDirectories.get(sessionId)
  if (directory === undefined) {
    directory = new SessionDirectory(headerCwd ?? process.cwd())
    sessionDirectories.set(sessionId, directory)
  }
  return directory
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
  if (isBackground || result.isError || isBackgroundStart(raw)) {
    return { card: 'generic', content: [{ type: 'text', text: `\`\`\`console\n${raw.replace(/\n+$/, '')}\n\`\`\`` }] }
  }
  const { body, ...exit } = parseExitStatus(raw)
  return { card: 'terminal', output: body, ...exit }
}

/**
 * Install per-agent and plugin-wide teardown hooks for bash persistent shells,
 * shell snapshots, and tracked session working directories.
 */
export function installBashLifecycle(ctx: Context): void {
  ctx.effect(
    () => () => {
      closeSessionShells('')
      cleanupSnapshots()
      sessionDirectories.clear()
    },
    'bash-plus shell teardown',
  )
  ctx.on('agent/disposed', ({ agent }) => {
    closeSessionShells(agent.session.id)
    sessionDirectories.delete(agent.session.id)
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
        description: descriptionPrompt(cfg),
      },
      timeout: { type: 'number', description: timeoutParameterDescription(cfg) },
      cwd: { type: 'string', description: 'Working directory for this command. Defaults to the session workspace; a relative path is resolved against the session cwd.' },
      ...cfg.enableRunInBackground ? { async: { type: 'boolean' as const, description: asyncParameterDescription(cfg) } } : {},
      // Upstream gives it no description of its own; the tool description says what it does.
      notify: { type: 'string' },
    },
    output: {
      schema: {
        oneOf: [
          { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', required: true, const: 'background' }, jobId: { type: 'string', required: true }, output: { type: 'object', additionalProperties: false, required: true, properties: { text: { type: 'string', required: true }, truncated: { type: 'boolean', required: true } } } } },
          { type: 'object', additionalProperties: false, properties: { kind: { type: 'string', required: true, const: 'foreground' }, exitCode: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] }, timedOut: { type: 'boolean', required: true }, aborted: { type: 'boolean', required: true }, stoppedByUser: { type: 'boolean' }, timeoutSeconds: { type: 'number' }, requestedTimeoutSeconds: { type: 'number' }, timeoutDisabled: { type: 'boolean' }, rmSafeInjectionFailed: { type: 'boolean' }, backgroundJobs: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { jobId: { type: 'string' }, command: { type: 'string', required: true }, pid: { type: 'integer' }, deadlineMs: { type: 'number' } } } }, fork: { type: 'object', additionalProperties: false, properties: { carried: { type: 'boolean', required: true }, jobs: { type: 'boolean', required: true } } }, wallTimeMs: { type: 'number', required: true }, workingDir: { type: 'string' }, minimized: { type: 'object', additionalProperties: false, properties: { filter: { type: 'string', required: true }, inputBytes: { type: 'number', required: true }, outputBytes: { type: 'number', required: true } } }, output: { type: 'object', additionalProperties: false, required: true, properties: { text: { type: 'string', required: true }, truncated: { type: 'boolean', required: true }, spillPath: { type: 'string' }, originalSpillPath: { type: 'string' }, totalLines: { type: 'number' }, totalBytes: { type: 'number' }, outputLines: { type: 'number' }, outputBytes: { type: 'number' }, elidedLines: { type: 'number' }, elidedBytes: { type: 'number' } } } } },
        ],
      },
      render: (_args, value) => [{ type: 'text', text: value.kind === 'background' ? value.output.text : renderBashResult(value) }],
      presentationMeta: (_args: unknown, value: unknown) => bashCardMeta(value),
    },
    async execute(args: BashToolArgs, exec) {
      const liveCfg = getConfig()
      validateBashArgs(args)
      const sessionId = exec.agent?.session.id ?? ANONYMOUS_SESSION
      const directory = sessionDirectoryFor(sessionId, exec.agent?.session.header.cwd)
      const endedIn = directory.enter()
      let command = args.command
      let requestedCwd = args.cwd
      if (requestedCwd === undefined) {
        const cd = extractCdWorkdir(command)
        if (cd !== null) {
          requestedCwd = cd.workdir
          command = cd.command
        }
      }

      const baseCwd = normalizeWindowsUnixTmpPath(directory.current)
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

      const deadline = resolveDeadline(args.timeout, liveCfg)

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

      const pattern = args.notify?.trim() || undefined
      let notify: CallNotify | undefined
      if (pattern !== undefined) {
        if (jobs === undefined || owner === undefined) throw new Error('notify is unavailable in this session.')
        // Compiled before anything runs: a bad regex fails the call instead of a job that never reports.
        notify = new CallNotify(pattern, deadline.effectiveMs !== 0,
          source => openNotifyChannel(() => ctx.get('agents')?.get(owner), source))
      }

      const jobOwnership = {
        ...owner !== undefined ? { owner } : {},
        ...Number.isSafeInteger(liveCfg.outputMaxBytes) && liveCfg.outputMaxBytes > 0
          ? { outputLimitBytes: liveCfg.outputMaxBytes }
          : {},
      }
      const run = {
        command, cwd: commandCwd, deadline, env, config: liveCfg,
        ...jobs === undefined ? {} : { childJobs: { jobs, spec: jobOwnership, ...notify === undefined ? {} : { notify } } },
      }

      const startManagedJob = (job: JobHandle): ManagedBashJob => startBashJob({ ...run, sessionId, job })

      const handOff = (jobId: string, managed: ManagedBashJob, byUser = false): BashBackgroundOutput => {
        managed.handOff()
        const soFar = managed.outputSoFar()
        return {
          kind: 'background',
          jobId,
          output: { ...soFar, text: renderBackgroundStart(jobId, soFar.text, timeoutDetails(deadline), { notifyPattern: notify?.pattern, byUser }) },
        }
      }

      // The description heads the job in the host's list. Children left by `cmd &` keep their own
      // command there: one call can leave several, and a shared heading would not tell them apart.
      const jobSpec = (start: (job: JobHandle) => JobHooks): JobSpec => ({
        ...jobOwnership,
        kind: 'bash' as const,
        label: command,
        ...args.description === undefined ? {} : { description: args.description },
        run: start,
      })

      /** What every call that ran to its end does last, however it was run. */
      const finish = (value: BashForegroundOutput, call: RunningCall): BashForegroundOutput => {
        if (value.workingDir !== undefined) endedIn(value.workingDir, requestedCwd !== undefined)
        return value.aborted && call.asked === 'stop' ? { ...value, stoppedByUser: true } : value
      }

      // Without a job there is nothing to let go of: the user can only stop it.
      const runForeground = async (): Promise<BashForegroundOutput> => {
        const call = openRunningCall(sessionId, exec.callId, ['stop'])
        try {
          const value = await runBash({ ...run, sessionKey: sessionId, signal: AbortSignal.any([exec.signal, call.signal]) })
          if (value.exitCode === null && exec.signal.aborted) throw abortError()
          return finish(value, call)
        } finally {
          call.close()
        }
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
        let managed: ManagedBashJob
        const id = jobs.start(jobSpec((job) => {
          managed = startManagedJob(job)
          return managed.hooks
        }))
        return handOff(id, managed!)
      }

      // A job from the start, so that it can be let go of while it runs.
      if (jobs !== undefined && backgroundSlotsAvailable() && !exec.signal.aborted) {
        const autoBgWaitMs = foregroundWindowMs(liveCfg.autoBackgroundMs, deadline)
        let managed: ManagedBashJob
        let id: JobId
        try {
          // Attached to this call: the job list leaves it out until the call lets go of it.
          id = jobs.start({ ...jobSpec((job) => {
            managed = startManagedJob(job)
            return managed.hooks
          }), attached: true })
        } catch {
          return runForeground()
        }

        const isLive = ({ status }: JobView): boolean => status === 'running' || status === 'stopping'
        const call = openRunningCall(sessionId, exec.callId, ['background', 'stop'])
        let live: boolean
        try {
          live = isLive(await jobs.wait(id, autoBgWaitMs, owner, AbortSignal.any([exec.signal, call.signal])))
        } catch {
          if (exec.signal.aborted || call.asked === undefined) {
            jobs.kill(id, owner, 'tool call aborted')
            // Nobody else knows this job. One that will not stop has to show up in the list.
            if (isLive(await jobs.wait(id, Math.max(1_000, deadline.effectiveMs), owner))) jobs.detach(id, owner)
            else jobs.remove(id, owner)
            throw abortError()
          }
          if (call.asked === 'stop') {
            jobs.kill(id, owner, 'stopped by the user')
            // Waited for, so that the registry does not announce the end of a job the model never heard of.
            live = isLive(await jobs.wait(id, STOP_GRACE_MS, owner))
          } else {
            live = isLive(jobs.get(id, owner))
          }
        } finally {
          call.close()
        }
        if (live) {
          jobs.detach(id, owner)
          return handOff(id, managed!, call.asked === 'background')
        }
        const value = await managed!.completion
        jobs.remove(id, owner)
        return finish(value, call)
      }

      return runForeground()
    },
    // Commands that overlap get a copy of the shell each; what looks at files waits (`bridge/command-order.ts`).
    isConcurrencySafe: () => true,
    presentCall: presentBashCall,
    presentResult: presentBashResult,
  }))

  return () => {
    disposeTool()
    disposeSection()
  }
}
