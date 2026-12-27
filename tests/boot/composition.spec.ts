/**
 * The mounted plugin with real shells and the real job registry, called the way
 * a model step calls it: what holds only once all the parts are together.
 */
import * as path from 'node:path'
import type { JobEvent } from '@deepseek-ai/dsh-jobs'
import { describe, expect, it, vi } from 'vitest'
import * as ToolPlus from '../../src/index.ts'
import { TOOL_SECTION_ORDERS } from '../../src/tool-section-orders.ts'
import { pluginHost } from '../support/plugin-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const PERSISTENT = { autoBackgroundMs: 0 }
/** Short commands finish inside it even when a busy machine takes seconds to start a shell. */
const WINDOWED = { autoBackgroundMs: 15_000 }
/** Nothing that sleeps finishes inside it. */
const NARROW = { autoBackgroundMs: 1_000 }
/** Every opt-in at once: none of them is on by default. */
const OPTED_IN = { ...PERSISTENT, bashDescriptionRequired: true, interceptorEnabled: true, maxBackgroundJobs: 1 }

describe('registration', () => {
  it('offers the tools, and only asks for what is required', async () => {
    const { ctx } = await pluginHost(PERSISTENT)
    for (const name of ['bash', 'read', 'write', 'edit', 'grep', 'glob']) expect(ctx.tools.get(name), name).toBeDefined()
    const { properties, required } = ctx.tools.get('bash')!.parameters as unknown as { properties: object; required?: string[] }
    expect(Object.keys(properties).sort()).toEqual(['async', 'command', 'cwd', 'description', 'notify', 'timeout'])
    expect(required).toEqual(['command'])
  })

  it('refuses to be mounted twice', async () => {
    const { ctx } = await pluginHost(PERSISTENT)
    await expect(ctx.plugin(ToolPlus as never, PERSISTENT as never)).rejects.toThrow(/already registered/)
  })

  it('puts its prompt sections where the host puts its own', async () => {
    const { systemPrompt } = (await pluginHost(PERSISTENT)).ctx
    // The constants are copied from the host's table; a renumbering there must show up here.
    for (const [tool, order] of Object.entries(TOOL_SECTION_ORDERS)) {
      expect(systemPrompt.getSectionOrder(`TOOL_${tool.toUpperCase()}` as never), tool).toBe(order)
    }
    const names = (await systemPrompt.assemble()).sections.map(section => section.name).filter(name => name in SECTIONS)
    expect(names).toEqual(Object.keys(SECTIONS))
  })
  const SECTIONS = { 'tool:bash': 1, 'tool:read': 1, 'tool:write': 1, 'tool:edit': 1, 'tool:glob': 1, 'tool:grep': 1 }
})

describe('opt-in settings', () => {
  it('are off by default', async () => {
    const { text, isError } = await (await pluginHost(PERSISTENT)).conversation().bash('cat package.json')
    expect(isError).toBe(false)
    expect(text).toContain('@xiaoso/dsh-tool-plus')
  })

  it('a required description, interception and the job cap refuse the call and say why', async () => {
    const { bash, jobOutput } = (await pluginHost(OPTED_IN)).conversation()
    const args = { description: 'spec' }
    expect(await bash('echo hi')).toMatchObject({ isError: true, text: expect.stringContaining('description') })
    expect(await bash('cat package.json', args)).toMatchObject({ isError: true, text: expect.stringContaining('Use the `read` tool') })
    const running = await bash('sleep 0.5', { ...args, async: true })
    expect(await bash('echo hi', { ...args, async: true })).toMatchObject({ isError: true, text: expect.stringContaining('at capacity (maxBackgroundJobs: 1)') })
    await jobOutput(running)
  })
})

describe('a call', () => {
  it.each([['persistent', PERSISTENT], ['windowed', WINDOWED]])('%s: reports the exit code or the deadline on the last line, once', async (_label, config) => {
    const { bash } = (await pluginHost(config)).conversation()
    expect(await bash('echo hello')).toMatchObject({ isError: false, text: expect.stringMatching(/^hello\n+(\[took [\d.]+s\])?$/) })
    expect((await bash('exit 3')).text).toMatch(/\n\[exit code: 3\]$/)
  })

  it('a deadline is named once', async () => {
    const { text } = await (await pluginHost(PERSISTENT)).conversation().bash('echo partial; sleep 30', { timeout: 5 })
    expect(text).toMatch(/^partial\n[^]*\n\[Command timed out after 5 seconds\]$/)
    expect(text.match(/timed out/g)).toHaveLength(1)
  })

  it.each([['persistent', PERSISTENT], ['windowed', WINDOWED]])('%s: shell state persists exactly as the description says', async (_label, config) => {
    const host = await pluginHost(config)
    const { bash } = host.conversation(tempDir())
    const elsewhere = tempDir()
    await bash(`export KEPT=yes; cd '${elsewhere}'`)
    const { text } = await bash('echo "[$KEPT]"; pwd')
    expect(text).toContain(elsewhere.replace(/\\/g, '/').split('/').at(-1))
    expect(host.ctx.tools.get('bash')!.description).toContain('carry over between calls')
    expect(text).toContain('[yes]')
  })

  it('wrapped in `bash -c`, it keeps nothing it set and is not said to', async () => {
    const host = await pluginHost({ useShellCommandWrapper: true })
    const [start, elsewhere] = [tempDir(), tempDir()]
    const { bash } = host.conversation(start)
    await bash(`export KEPT=yes; cd '${elsewhere}'`)
    const { text } = await bash('echo "[$KEPT]"; pwd')
    expect(text).toContain('[]')
    expect(text).toContain(path.basename(start))
    // The one form the description makes an exception for.
    await bash(`cd '${elsewhere}' && true`)
    expect((await bash('pwd')).text).toContain(path.basename(elsewhere))
    const { description } = host.ctx.tools.get('bash')!
    expect(description).not.toContain('carry over between calls')
    expect(description).toContain('except a leading `cd <dir> && ...`')
  })

  it('goes on with the same state while another one runs in the background', async () => {
    const { bash, jobOutput } = (await pluginHost(NARROW)).conversation()
    await bash('export KEPT=yes')
    const slow = await bash('sleep 3; export LATE=yes; echo "slow [$KEPT]"')
    expect(slow.text).toContain('backgrounded as job')
    await bash('export MEANWHILE=yes')
    expect((await bash('echo "[$KEPT$MEANWHILE$LATE]"')).text).toContain('[yesyes]')
    expect(await jobOutput(slow)).toContain('slow [yes]')
    expect((await bash('echo "[$KEPT$MEANWHILE$LATE]"')).text).toContain('[yesyesyes]')
  })
})

describe('background jobs', () => {
  it('an explicit one hands its output to the job registry', async () => {
    const { bash, jobOutput } = (await pluginHost(PERSISTENT)).conversation()
    const started = await bash('echo from-the-job', { async: true })
    expect(started).toMatchObject({ isError: false, text: expect.stringMatching(/^\[backgrounded as job \S+, deadline \d+s total; result arrives as follow-up; never poll\]$/) })
    expect(await jobOutput(started)).toBe('from-the-job\n')
  })

  it('a long report ends with where the rest is', async () => {
    const { bash, jobOutput } = (await pluginHost(PERSISTENT)).conversation()
    expect(await jobOutput(await bash('seq 1 30000', { async: true }))).toMatch(/\[Output truncated .*Full output: .*dsh-bash-spill.*\]$/)
  })

  it('a call that outlives the window becomes one', async () => {
    const { ctx, conversation } = await pluginHost({ ...NARROW, maxTimeoutMs: 0 })
    const { bash, call, jobOutput } = conversation()
    let value: unknown
    ctx.on('tools/execute', async (_exec, next) => {
      const result = await next()
      value ??= result.value
      return result
    })
    // Starting the session's shell can take longer than the window on a busy machine.
    await bash('true')
    value = undefined
    const slow = await bash('echo early; sleep 1.5; echo late', { timeout: 0 })
    // It says what was printed so far, and in the value too: a PTC program reads `output.text`.
    expect(slow.text).toMatch(/^early\n\n\[backgrounded as job \S+, no deadline; result arrives as follow-up; never poll\]$/)
    expect(value).toMatchObject({ kind: 'background', output: { text: slow.text, truncated: false } })
    expect(await jobOutput(slow)).toBe('early\nlate\n')
    // The id is the one dsh's own job tools take.
    const id = /as job (\S+),/.exec(slow.text)![1]
    expect(await call('job_output', { job_id: id })).toMatchObject({ isError: false, text: expect.stringContaining('late') })
  })

  it('every call is one the registry can let go of, whatever the threshold', async () => {
    const { ctx, conversation } = await pluginHost(PERSISTENT)
    const { agent, bash } = conversation()
    const running = bash('sleep 1; echo inline')
    await vi.waitFor(() => expect(ctx.jobs.list(agent.id)).toMatchObject([{ label: 'sleep 1; echo inline', attached: true }]))
    expect((await running).text).toContain('inline')
    expect(ctx.jobs.list(agent.id)).toEqual([])
  })

  it('the job list leaves a call out until it moves to the background', async () => {
    const { conversation } = await pluginHost({ autoBackgroundMs: 2_000 })
    const { bash, call } = conversation()
    const listed = async (): Promise<string> => (await call('job_list', {})).text
    const running = bash('sleep 4; echo done-waiting')
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(await listed()).not.toContain('done-waiting')
    const started = await running
    expect(started.text).toContain('backgrounded as job')
    expect(await listed()).toContain('done-waiting')
  })

  it('a call that finishes inside the window leaves no completion notice', async () => {
    const { ctx, conversation } = await pluginHost(WINDOWED)
    const settled: Array<Extract<JobEvent, { type: 'settled' }>> = []
    const stop = ctx.jobs.events.subscribe({ owners: 'all' }, (event) => { if (event.type === 'settled') settled.push(event) })
    await conversation().bash('echo inline')
    // The registry reports only settlements nobody was waiting for.
    expect(settled.find(({ job }) => job.label === 'echo inline')?.awaited).toBe(true)
    stop()
  })

  it('is headed by the description of the call, and a child it left by its own command', async () => {
    const { ctx, conversation } = await pluginHost(NARROW)
    const { bash } = conversation()
    const headings = new Map<string, string | undefined>()
    const stop = ctx.jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type === 'settled') headings.set(event.job.label, event.job.description)
    })
    await bash('echo asked', { async: true, description: 'Asked for it' })
    await bash('sleep 2; echo outlived', { description: 'Outlived the window' })
    await bash('echo untitled', { async: true })
    await bash('sleep 2.5 &', { description: 'Left a child' })
    await vi.waitFor(() => expect(Object.fromEntries(headings)).toMatchObject({
      'echo asked': 'Asked for it',
      'sleep 2; echo outlived': 'Outlived the window',
      'echo untitled': undefined,
      'sleep 2.5': undefined,
    }), { timeout: 15_000 })
    stop()
  })

  it('its shell runs the init script too', async () => {
    vi.stubEnv('DSH_HOME', tempDir({ 'tool-plus/bash-init.sh': 'export FROM_INIT=yes\n' }))
    const { bash, jobOutput } = (await pluginHost(WINDOWED)).conversation()
    expect((await bash('echo "[$FROM_INIT]"')).text).toContain('[yes]')
    expect(await jobOutput(await bash('echo "[$FROM_INIT]"', { async: true }))).toContain('[yes]')
    vi.unstubAllEnvs()
  })
})
