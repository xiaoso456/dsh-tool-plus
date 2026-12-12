/**
 * Keyless composition-boot tests: the plugin mounted with its real service
 * dependencies (tools registry, jobs registry + controller, shell-env),
 * driven through `ctx.tools.execute` exactly like the repo's own tool tests.
 * Requires bash on PATH (Git Bash on Windows); self-skips otherwise.
 * @module tests
 */

import { existsSync } from 'node:fs'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Context, type Fiber } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobEvent, JobId, JobRead } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionDataPersisted from '@deepseek-ai/dsh-session-data-persisted'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ToolExecutorNative from '@deepseek-ai/dsh-tool-registry-native'
import * as ToolTasks from '@deepseek-ai/dsh-tool-jobs'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as BashPlus from '../../src/index.ts'
import { TOOL_SECTION_ORDERS } from '../../src/tool-section-orders.ts'
import { getShellConfig } from '../../src/tools/bash/bash-executor.ts'

const bashAvailable = ((): boolean => {
  try {
    const { shell } = getShellConfig()
    return shell === 'bash' ? existsSync('/bin/bash') || process.platform !== 'win32' : existsSync(shell)
  } catch {
    return false
  }
})()

const describeBash = bashAvailable ? describe : describe.skip

const testToolSignal = new AbortController().signal

async function setup(autoBackgroundMs: number, extra: { maxBackgroundJobs?: number; bashDescriptionRequired?: boolean } = {}): Promise<{ ctx: Context; dispose: () => Promise<void> }> {
  const ctx = new Context()
  const fibers = [
    await ctx.plugin(SessionDataPersisted),
    await ctx.plugin(SystemPrompt),
    await ctx.plugin(ToolRuntime),
    await ctx.plugin(ToolExecutorNative),
    await ctx.plugin(SessionProjection),
    await ctx.plugin(AgentRegistry),
    await ctx.plugin(SessionStore),
    await ctx.plugin(LocalJobRegistry),
    await ctx.plugin(ToolTasks),
    await ctx.plugin(BashEnvPlugin),
    await ctx.plugin(LocalFileSystem, { cwd: process.cwd() }),
    await ctx.plugin(BashPlus, { autoBackgroundMs, ...extra }),
  ]
  return {
    ctx,
    dispose: async () => {
      for (const fiber of fibers.reverse()) await fiber.dispose()
    },
  }
}

interface BashParameters {
  properties: Record<string, { description?: string }>
  required?: string[]
}

/** The registered bash schema as the host exposes it (required is normalized to a top-level array). */
function bashParameters(ctx: Context): BashParameters {
  const parameters = ctx.tools.get('bash')?.parameters
  if (!parameters) throw new Error('bash tool is not registered')
  return parameters as unknown as BashParameters
}

/** Fake Agent with the shared identity and a dedicated lifecycle fiber. */
function registerFakeAgent(ctx: Context, sessionId: string, fibers: Fiber[]): Agent {
  const scopeFiber = ctx.plugin(() => {})
  fibers.push(scopeFiber)
  const id = SessionId(sessionId)
  const agent = {
    id,
    ctx: scopeFiber.ctx,
    inject: () => {},
    session: { id, header: { version: 0, id, createdAt: 0 } },
  } as unknown as Agent
  ctx.agents.register(agent)
  return agent
}

let callCounter = 0
/**
 * One call through the real executor, shaped like a model step. 0.2.2 replaced
 * the single-call `execute({ callId, name, arguments })` input with a `calls`
 * batch of `ToolCallBlock`s carrying raw JSON arguments, and settles into a
 * `ToolBatchResult`; the helper unwraps the one result the assertions read.
 */
async function call(ctx: Context, name: string, args: unknown, agent?: Agent) {
  const id = ToolCallId(`call-${++callCounter}`)
  const batch = await ctx.tools.execute({
    signal: testToolSignal,
    calls: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
    ...agent !== undefined ? { agent } : {},
  })
  return batch.results[0]!.result
}

function textOf(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

async function waitForJob(ctx: Context, id: string, agent: Agent, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    // 0.1.7 fences owned-job access by SESSION id (`agent.id`), not the Agent instance.
    const snapshot = ctx.jobs.get(id as JobId, agent.id)
    if (snapshot.status !== 'running' && snapshot.status !== 'stopping') return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`job ${id} did not settle within ${timeoutMs}ms`)
}

/**
 * The model-facing text of one consuming read: the registry hands out ring
 * chunks, and `log` chunks are producer narration the model never sees.
 */
function readText(read: Pick<JobRead, 'chunks'>): string {
  return read.chunks.filter(chunk => chunk.channel !== 'log').map(chunk => chunk.text).join('')
}

/** Foreground-semantics harness: auto-backgrounding disabled. */
describeBash('bash-plus composition', () => {
  let ctx: Context
  let agent: Agent
  let dispose: () => Promise<void>
  const agentFibers: Fiber[] = []

  beforeEach(async () => {
    const harness = await setup(0)
    ctx = harness.ctx
    dispose = harness.dispose
    agent = registerFakeAgent(ctx, `boot-fg-${callCounter}`, agentFibers)
  })

  afterEach(async () => {
    for (const fiber of agentFibers.reverse()) await fiber.dispose()
    agentFibers.length = 0
    await dispose()
  })

  it('registers the bash tool under the dsh tool registry', () => {
    const tool = ctx.tools.get('bash')
    expect(tool).toBeDefined()
    const parameters = bashParameters(ctx)
    const properties = parameters.properties
    expect(properties).toHaveProperty('command')
    expect(properties).toHaveProperty('async')
    expect(properties).toHaveProperty('timeout')
    expect(properties).toHaveProperty('cwd')
    expect(properties).not.toHaveProperty('workdir')
    expect(properties).not.toHaveProperty('env')
    expect(properties).not.toHaveProperty('timeoutMs')
    expect(parameters.required ?? []).not.toContain('description')
    expect(parameters.properties.description?.description).toMatch(/^Optional one-line/)
  })

  it('accepts a call without description by default', async () => {
    const parameters = bashParameters(ctx)
    expect(parameters.required ?? []).not.toContain('description')
    expect(parameters.properties.description?.description).toMatch(/^Optional one-line/)
    const result = await call(ctx, 'bash', { command: 'echo no-description' }, agent)
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('no-description')
  })

  it('rejects a call without description when the requirement is enabled', async () => {
    const harness = await setup(0, { bashDescriptionRequired: true })
    const requiredAgent = registerFakeAgent(harness.ctx, `boot-required-${callCounter}`, agentFibers)
    try {
      const parameters = bashParameters(harness.ctx)
      expect(parameters.required).toContain('description')
      expect(parameters.properties.description?.description).toMatch(/^One-line/)
      const result = await call(harness.ctx, 'bash', { command: 'echo no-description' }, requiredAgent)
      expect(result.isError).toBe(true)
      expect(textOf(result)).toContain('description')
    } finally {
      await harness.dispose()
    }
  })

  it('describes shell persistence truthfully when auto-background is off', () => {
    // autoBackgroundMs=0 时命令走同一个持久 Shell，描述才能承诺变量保持。
    expect(ctx.tools.get('bash')?.description).toContain('carry over between calls')
  })

  it('registers the tool:bash system prompt section', async () => {
    // dsh 0.3.0 起同一层里的同名 section 可以叠加（不再抛错），所以直接认组装结果：
    // 插件注册的那一段只出现一次，位置与文案都是插件自己的。
    const sections = (await ctx.systemPrompt.assemble()).sections
    const bash = sections.filter(section => section.name === 'tool:bash')
    expect(bash).toHaveLength(1)
    expect(bash[0]?.order).toBe(TOOL_SECTION_ORDERS.bash)
    expect(bash[0]?.text).toContain('MUST use specialized tool over shell equivalent')
  })

  it('keeps tool guidance in the official prompt order', async () => {
    // The numbers live in src/tool-section-orders.ts and are pinned to the
    // host's allocation table by tests/unit/tool-section-orders.spec.ts; this
    // checks the assembled order against the anchors the host adds in PTC /
    // plan mode.
    const sp = ctx.systemPrompt
    sp.section({ name: 'probe:plan-policy', order: sp.getSectionOrder('PLAN_POLICY'), text: '' })
    sp.section({ name: 'probe:ptc-only', order: sp.getSectionOrder('PTC_ONLY'), text: '' })
    sp.section({ name: 'probe:file-reference', order: sp.getSectionOrder('FILE_REFERENCE'), text: '' })

    const names = (await sp.assemble()).sections.map(section => section.name)
    const at = (name: string): number => names.indexOf(name)
    // dsh's own ptc.spec.ts: the run_code-only rule is worthless after the
    // guidance it qualifies; plan mode and file references come before tools too.
    for (const anchor of ['probe:plan-policy', 'probe:ptc-only', 'probe:file-reference']) {
      expect(at(anchor)).toBeGreaterThanOrEqual(0)
      for (const tool of ['tool:bash', 'tool:read', 'tool:write', 'tool:edit', 'tool:glob', 'tool:grep']) {
        expect(at(tool)).toBeGreaterThan(at(anchor))
      }
    }
    // The shell leads the per-tool guidance (official allocation, TOOL_BASH 1000).
    expect(at('tool:bash')).toBeLessThan(at('tool:read'))
  })

  it('executes a command and returns the exit marker contract', async () => {
    const ok = await call(ctx, 'bash', { command: 'echo hello-boot', description: 'test echo' }, agent)
    expect(ok.isError).toBe(false)
    expect(textOf(ok)).toContain('hello-boot')
    // A zero exit carries no marker; non-zero exits anchor the final line.
    const failed = await call(ctx, 'bash', { command: 'exit 3', description: 'fail' }, agent)
    expect(failed.isError).toBe(false)
    expect(textOf(failed)).toMatch(/\n\[exit code: 3\]$/)
  })

  it('persists cd across calls in one session', async () => {
    const first = await call(ctx, 'bash', { command: 'cd /tmp && pwd', description: 'change dir' }, agent)
    const dir = textOf(first).match(/^(.+)$/m)?.[1]
    expect(dir).toBeTruthy()
    const second = await call(ctx, 'bash', { command: 'pwd', description: 'show cwd' }, agent)
    expect(textOf(second)).toContain(dir!)
  })

  it('does not intercept shell commands by default (interceptorEnabled defaults to false)', async () => {
    // User decision 2026-10-18: interception defaults OFF — the SWE-bench run
    // showed grep interception cost +21.7% steps and +24.5% net tokens.
    const result = await call(ctx, 'bash', { command: 'cat package.json', description: 'read file' }, agent)
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('@xiaoso/dsh-tool-plus')
  })

  it('intercepts cat once interceptorEnabled is turned on', async () => {
    const harness = await setup(0, { interceptorEnabled: true })
    const fibers: Fiber[] = []
    try {
      const onAgent = registerFakeAgent(harness.ctx, `boot-intercept-${callCounter}`, fibers)
      const result = await call(harness.ctx, 'bash', { command: 'cat package.json', description: 'read file' }, onAgent)
      expect(result.isError).toBe(true)
      expect(textOf(result)).toContain('Use the `read` tool')
    } finally {
      for (const fiber of fibers.reverse()) await fiber.dispose()
      await harness.dispose()
    }
  })

  it('supports async through ctx.jobs and job reads', async () => {
    const started = await call(ctx, 'bash', {
      command: 'echo job-output-line && sleep 0.2',
      description: 'background echo',
      async: true,
    }, agent)
    expect(started.isError).toBe(false)
    // dsh 0.2.1 replaced the `bash-<counter>` identity with the short-UUID
    // `bash-<16 hex>` one, so the whole suffix has to survive extraction.
    const id = textOf(started).match(/job (bash-[0-9a-z]+)/)?.[1]
    expect(id).toBeTruthy()
    await waitForJob(ctx, id!, agent)
    // 0.2.2's `job_output` plugin consumes the ring when it hands the settlement
    // notice to the model, so a consuming read here is empty by design; the
    // retained ring still serves the same bytes by absolute offset.
    const read = ctx.jobs.readAt(id as JobId, 0, agent.id)
    expect(readText(read)).toContain('job-output-line')
  })

  it('points the settled completion read at the spill file for large output', async () => {
    // ~160KB raw: past the sink spill point (~70K) so a spill file exists, and
    // past the 10KB completion-truncation trigger so the notice carries it.
    const started = await call(ctx, 'bash', {
      command: 'seq 1 30000',
      description: 'large background output',
      async: true,
    }, agent)
    expect(started.isError).toBe(false)
    const id = textOf(started).match(/job (bash-[0-9a-z]+)/)?.[1]
    expect(id).toBeTruthy()
    await waitForJob(ctx, id!, agent)
    const read = ctx.jobs.read(id as JobId, agent.id)
    // Regression guard: the producer appends the settled completion message —
    // the configured truncation WITH the spill path — before `done` settles, so
    // it lands in the ring; a lost append silently degrades every background
    // completion to its raw streamed output.
    expect(readText(read)).toContain('[Output truncated')
    expect(readText(read)).toMatch(/Full output: .*dsh-bash-spill/)
  })

  it('clamps tiny timeouts up to 1s instead of failing instantly', async () => {
    const result = await call(ctx, 'bash', { command: 'sleep 0.5', description: 'sleep', timeout: 0.001 }, agent)
    expect(result.isError).toBe(false)
    expect(textOf(result)).not.toContain('[timed out')
  }, 15_000)

  it('reports timeouts with the timed-out marker', async () => {
    const result = await call(ctx, 'bash', { command: 'sleep 5', description: 'sleep long', timeout: 1 }, agent)
    expect(textOf(result)).toContain('[Command timed out after 1 seconds]')
  })

  it('rejects a second bash tool registration', async () => {
    await expect(ctx.plugin(BashPlus, { autoBackgroundMs: 0 })).rejects.toThrow(/already registered/)
  })
})

/** Concurrency-capped mounting: the second concurrent job is refused at capacity. */
describeBash('bash-plus background capacity', () => {
  let ctx: Context
  let agent: Agent
  let dispose: () => Promise<void>
  const agentFibers: Fiber[] = []

  beforeEach(async () => {
    const harness = await setup(300_000, { maxBackgroundJobs: 1 })
    ctx = harness.ctx
    dispose = harness.dispose
    agent = registerFakeAgent(ctx, `boot-cap-${callCounter}`, agentFibers)
  })

  afterEach(async () => {
    for (const fiber of agentFibers.reverse()) await fiber.dispose()
    agentFibers.length = 0
    await dispose()
  })

  it('refuses a second concurrent background job at the cap', async () => {
    const first = await call(ctx, 'bash', {
      command: 'sleep 0.5',
      description: 'first background job',
      async: true,
    }, agent)
    expect(first.isError).toBe(false)
    const second = await call(ctx, 'bash', {
      command: 'echo should-not-run',
      description: 'second background job',
      async: true,
    }, agent)
    expect(second.isError).toBe(true)
    expect(textOf(second)).toContain('at capacity (maxBackgroundJobs: 1)')
    const id = textOf(first).match(/job (bash-[0-9a-z]+)/)?.[1]
    if (id !== undefined) await waitForJob(ctx, id, agent)
  })
})

/** Auto-backgrounding runs with a 1s threshold so tests stay fast. */
describeBash('bash-plus auto-backgrounding', () => {
  it('describes shell persistence truthfully when every call gets its own shell', async () => {
    const harness = await setup(60_000)
    try {
      // 自动后台开着时每条命令都在独立的作业 Shell 里跑，不能承诺变量保持。
      expect(harness.ctx.tools.get('bash')?.description).toContain('does not persist between calls')
    } finally {
      await harness.dispose()
    }
  })

  let ctx: Context
  let agent: Agent
  let dispose: () => Promise<void>
  const agentFibers: Fiber[] = []

  beforeEach(async () => {
    const harness = await setup(1_000)
    ctx = harness.ctx
    dispose = harness.dispose
    agent = registerFakeAgent(ctx, `boot-ab-${callCounter}`, agentFibers)
  })

  afterEach(async () => {
    for (const fiber of agentFibers.reverse()) await fiber.dispose()
    agentFibers.length = 0
    await dispose()
  })

  it('finishes inside the wait window as a foreground result', async () => {
    const result = await call(ctx, 'bash', { command: 'sleep 0.3 && echo done-inline', description: 'quick' }, agent)
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('done-inline')
    expect(textOf(result)).not.toContain('Backgrounded as job')
  })


  it('sources the fixed init script on the job path (issue #6)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-compose-init-'))
    fs.mkdirSync(path.join(dir, 'tool-plus'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'tool-plus', 'bash-init.sh'), 'export TP_COMPOSE_INIT=yes\n')
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    try {
      const result = await call(ctx, 'bash', { command: 'printf "C=%s" "$TP_COMPOSE_INIT"', description: 'init probe' }, agent)
      expect(result.isError).toBe(false)
      expect(textOf(result)).toContain('C=yes')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  it.skipIf(process.platform !== 'win32')('injects the Git PATH prefix on job shells (issue #6)', async () => {
    const harness = await setup(60_000)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-issue6-home-'))
    const previous = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    // 宿主进程若本身就带着前缀（在插件自己的 shell 里跑测试），断言就退化成
    // 验证继承而非注入；先摘掉，确保这条只证明插件注入。
    const ambientPrefix = process.env.TOOL_PLUS_PATH_PREFIX
    delete process.env.TOOL_PLUS_PATH_PREFIX
    const localFibers: Fiber[] = []
    const testAgent = registerFakeAgent(harness.ctx, `issue6-${callCounter}`, localFibers)
    try {
      // 默认配置下前台命令也走作业 shell。
      const foreground = await call(harness.ctx, 'bash', { command: 'printf "P=%s" "${TOOL_PLUS_PATH_PREFIX:-}"', description: 'prefix' }, testAgent)
      expect(textOf(foreground)).toMatch(/P=[^\n]*Git/)
      // 显式 async 也必须同样 source。
      const background = await call(harness.ctx, 'bash', { command: 'printf "P=%s" "${TOOL_PLUS_PATH_PREFIX:-}"', description: 'prefix bg', async: true }, testAgent)
      const id = textOf(background).match(/job (bash-[0-9a-z]+)/)?.[1]
      expect(id).toBeTruthy()
      await waitForJob(harness.ctx, id!, testAgent, 20_000)
      const read = harness.ctx.jobs.readAt(id as JobId, 0, testAgent.id)
      expect(readText(read)).toMatch(/P=[^\n]*Git/)
      // 没有个人副本时内置默认脚本必须被物化。
      const defaultScript = path.join(os.tmpdir(), 'tool-plus-init-default.sh')
      expect(fs.existsSync(defaultScript)).toBe(true)
      expect(fs.readFileSync(defaultScript, 'utf8')).toContain('TOOL_PLUS_PATH_PREFIX')
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      if (ambientPrefix !== undefined) process.env.TOOL_PLUS_PATH_PREFIX = ambientPrefix
      for (const fiber of localFibers.reverse()) await fiber.dispose()
      await harness.dispose()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 40_000)
  it('hands back a job id when the command outlives the window', async () => {
    const result = await call(ctx, 'bash', { command: 'sleep 3', description: 'slow', timeout: 60 }, agent)
    expect(result.isError).toBe(false)
    expect(textOf(result)).toContain('Backgrounded as job')
  }, 30_000)

  it('updates the session cwd from a windowed background run', async () => {
    const first = await call(ctx, 'bash', { command: 'cd /tmp && pwd', description: 'change dir' }, agent)
    const dir = textOf(first).match(/^(.+)$/m)?.[1]
    expect(dir).toBeTruthy()
    const second = await call(ctx, 'bash', { command: 'pwd', description: 'show cwd' }, agent)
    expect(textOf(second)).toContain(dir!)
  })

  it('settles inside the window as an awaited job, so no completion notice follows', async () => {
    // 0.1.7 dropped `JobHooks.readOutput` — the 0.1.5 way this plugin silenced
    // the completion notice for a run whose id the model never saw. Its
    // replacement is a live `jobs.wait`: the settlement that releases one is
    // `awaited`, and `dsh-tool-jobs` reports only unawaited settlements.
    const settled: JobEvent[] = []
    const off = ctx.jobs.events.subscribe({ owners: 'all' }, (event) => { if (event.type === 'settled') settled.push(event) })
    try {
      const command = 'sleep 0.2 && echo windowed-inline'
      const result = await call(ctx, 'bash', { command, description: 'quick' }, agent)
      expect(textOf(result)).toContain('windowed-inline')
      const event = settled.find(item => item.type === 'settled' && item.job.label === command)
      expect(event?.type === 'settled' && event.awaited).toBe(true)
    } finally {
      off()
    }
  })
})
