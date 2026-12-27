/** `cmd &` children that outlive their command: they become jobs the model can read, stop and hear from. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginHost, type CallResult, type Conversation, type PluginHost } from '../support/plugin-host.ts'
import { tempDir } from '../support/tool-fixtures.ts'

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const jobIds = (text: string): JobId[] => [...text.matchAll(/^- job (bash-\w+)/gm)].map(match => match[1] as JobId)

const used: Array<{ host: PluginHost; conversation: Conversation }> = []
async function start(config: Parameters<typeof pluginHost>[0] = {}, cwd = tempDir()) {
  const host = await pluginHost(config)
  const conversation = host.conversation(cwd)
  used.push({ host, conversation })
  /** Wait for a child and return all it printed, with how it ended. */
  const ended = async (id: JobId) => {
    const view = await host.ctx.jobs.wait(id, 10_000, conversation.agent.id)
    return { status: view.status, detail: view.detail, text: host.ctx.jobs.readAt(id, 0, conversation.agent.id).chunks.map(chunk => chunk.text).join('') }
  }
  const live = () => host.ctx.jobs.list(conversation.agent.id).filter(job => job.status === 'running')
  return { host, conversation, cwd, ended, live }
}

afterEach(async () => {
  for (const { host, conversation: { agent } } of used.splice(0)) {
    for (const job of host.ctx.jobs.list(agent.id)) host.ctx.jobs.kill(job.id, agent.id)
  }
})

describe('a child that outlives the call', () => {
  it('is named in the result, and what it prints later can be read', async () => {
    const { conversation, ended } = await start({ maxTimeoutMs: 0 })
    const result = await conversation.bash('(sleep 0.4; echo 迟到 LATE; exit 3) & echo now')
    expect(result.text).toMatch(/^now\n\n(?:\[took .*\]\n)?Still running:\n- job bash-\w+ — .*LATE.*; no deadline\nResults arrive as follow-ups\. Killed at session end\.$/)
    const [id] = jobIds(result.text)
    expect(await ended(id!)).toEqual({ status: 'completed', detail: 'exit code: 3', text: '迟到 LATE\n' })
  })

  it('each gets its own id; one that ended before the call returned gets none', async () => {
    const { conversation, ended } = await start()
    const { text } = await conversation.bash('(sleep 0.4; echo first) & (sleep 0.5; echo second) & (echo quick) & wait %3; echo now')
    const ids = jobIds(text)
    expect(ids).toHaveLength(2)
    expect((await Promise.all(ids.map(ended))).map(({ text }) => text)).toEqual(['first\n', 'second\n'])
    expect((await conversation.bash('sleep 0.1 & wait; echo done')).text).not.toContain('Still running')
  })

  it('does not lose the start of a long output while the call is still running', async () => {
    const { conversation, ended } = await start()
    const [id] = jobIds((await conversation.bash('(for i in $(seq 1 3000); do echo "行 $i"; done; sleep 0.4; echo END) & sleep 0.1; echo now')).text)
    expect((await ended(id!)).text).toBe(`${Array.from({ length: 3000 }, (_, i) => `行 ${i + 1}`).join('\n')}\nEND\n`)
  })

  it('does not wait for a program it left holding its output', async () => {
    const { conversation, ended } = await start()
    const holder = `node -e "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { detached: true, stdio: 'inherit' }).unref(); console.log('started')"`
    const [id] = jobIds((await conversation.bash(`(sleep 0.3; ${holder}) & echo now`)).text)
    const started = Date.now()
    expect((await ended(id!)).text).toContain('started\n')
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('that starts one of its own hands it on', async () => {
    const { conversation, ended } = await start()
    const [outer] = jobIds((await conversation.bash('( (sleep 0.9; echo inner) & sleep 0.3; echo outer ) & echo now')).text)
    const { text } = await ended(outer!)
    expect(text).toMatch(/^outer\nStill running:\n- job bash-/)
    expect((await ended(jobIds(text)[0]!)).text).toBe('inner\n')
  })
})

describe('stopping', () => {
  it.each(['deadline', 'job_kill'])('a command by its %s takes its own children along, and nothing an earlier one left', async (how) => {
    // With a threshold, a command whose deadline is near would move to the background instead.
    const { conversation, cwd, live } = await start({ autoBackgroundMs: 0 })
    const loop = (file: string): string => `bash -c 'while :; do echo t >> ${file}; sleep 0.1; done' > /dev/null 2>&1 &`
    const size = (file: string): number => fs.existsSync(path.join(cwd, file)) ? fs.statSync(path.join(cwd, file)).size : 0
    await conversation.bash(loop('earlier'))
    const command = `${loop('own')} sleep 30`
    if (how === 'deadline') expect((await conversation.bash(command, { timeout: 2 })).text).toContain('timed out')
    else {
      const [, id] = /as job (\S+),/.exec((await conversation.bash(command, { async: true })).text)!
      await expect.poll(() => size('own'), { timeout: 5_000 }).toBeGreaterThan(0)
      await conversation.call('job_kill', { job_id: id })
    }
    expect(size('own')).toBeGreaterThan(0)
    await sleep(2_500)
    const [own, earlier] = [size('own'), size('earlier')]
    await sleep(700)
    expect(size('own')).toBe(own)
    expect(size('earlier')).toBeGreaterThan(earlier)
    expect(live()).toHaveLength(1)
  }, 20_000)

  /** A child that writes a line every 100 ms, so a dead one is told from a silent one. */
  const ticking = (prefix: string): string => `${prefix} bash -c 'while :; do echo t >> ticks; sleep 0.1; done' > /dev/null 2>&1 &`
  const ticks = (cwd: string): number => fs.existsSync(path.join(cwd, 'ticks')) ? fs.readFileSync(path.join(cwd, 'ticks'), 'utf8').length : 0
  const expectDead = async (cwd: string): Promise<void> => {
    await sleep(300)
    const after = ticks(cwd)
    await sleep(500)
    expect(ticks(cwd)).toBe(after)
  }

  it.each(['', 'nohup'])('`job_kill` ends the process itself (%s &)', async (prefix) => {
    const { conversation, cwd, ended } = await start()
    const [id] = jobIds((await conversation.bash(ticking(prefix))).text)
    await expect.poll(() => ticks(cwd), { timeout: 5_000 }).toBeGreaterThan(4)
    expect((await conversation.call('job_kill', { job_id: id })).isError).toBe(false)
    expect((await ended(id!)).status).toBe('killed')
    await expectDead(cwd)
  })

  it('all of them end with the session', async () => {
    const { conversation, cwd } = await start()
    await conversation.bash(ticking('nohup'))
    await expect.poll(() => ticks(cwd), { timeout: 5_000 }).toBeGreaterThan(4)
    await conversation.agent.ctx.fiber.dispose()
    await expectDead(cwd)
  })

  it('one child does not take the others along, nor later calls', async () => {
    const { conversation, ended } = await start()
    const [kept, killed] = jobIds((await conversation.bash('(sleep 0.8; echo kept) & sleep 30 &')).text)
    await conversation.call('job_kill', { job_id: killed })
    expect((await conversation.bash('echo next')).text).toContain('next')
    expect((await ended(kept!)).text).toBe('kept\n')
  })
})

describe('time limit', () => {
  /** Leaves a child with one of its own, and prints nothing that ends the call early. */
  const NESTED = '( (while :; do echo t >> inner; sleep 0.1; done) & while :; do echo t >> outer; sleep 0.1; done ) > /dev/null 2>&1 & echo now'
  const size = (cwd: string, file: string): number => fs.existsSync(path.join(cwd, file)) ? fs.readFileSync(path.join(cwd, file), 'utf8').length : 0
  const UNLIMITED = { autoBackgroundMs: 90_000, maxTimeoutMs: 0 }
  const LIMITED = { ...UNLIMITED, maxTimeoutMs: 2_000 }

  it.each<[label: string, config: typeof UNLIMITED, args: { timeout?: number; async?: boolean }]>([
    ['the `timeout` of the call', UNLIMITED, { timeout: 2 }],
    ['the hard limit, `timeout` omitted', LIMITED, {}],
    ['the hard limit, `timeout: 0`', LIMITED, { timeout: 0 }],
    ['the hard limit, a longer `timeout`', LIMITED, { timeout: 30 }],
    ['the hard limit, in the persistent shell', { ...LIMITED, autoBackgroundMs: 0 }, {}],
    ['the hard limit, started in the background', LIMITED, { async: true }],
  ])('is %s, and ends the whole tree', async (_label, config, args) => {
    const { conversation, cwd, ended } = await start(config)
    const began = Date.now()
    const started = await conversation.bash(NESTED, args)
    const text = args.async === true ? await conversation.jobOutput(started) : started.text
    expect(text).toMatch(/; deadline in (?:1\.\d|2\.0)s\n/)
    const [id] = jobIds(text)
    expect(await ended(id!)).toMatchObject({ status: 'failed', detail: 'Command timed out after 2 seconds' })
    expect(Date.now() - began).toBeGreaterThan(1_800)
    expect(Date.now() - began).toBeLessThan(6_000)
    await sleep(300)
    const after = [size(cwd, 'outer'), size(cwd, 'inner')]
    expect(Math.min(...after)).toBeGreaterThan(3)
    await sleep(500)
    expect([size(cwd, 'outer'), size(cwd, 'inner')]).toEqual(after)
  })

  it.each([[{}], [{ timeout: 0 }]])('there is none without a hard limit: %j', async (args) => {
    const { conversation, cwd, live } = await start(UNLIMITED)
    expect((await conversation.bash(NESTED, args)).text).toContain('; no deadline')
    await sleep(2_500)
    expect(live()).toHaveLength(1)
    const before = size(cwd, 'inner')
    await expect.poll(() => size(cwd, 'inner')).toBeGreaterThan(before)
  })

  it('is handed on to what an ended child leaves running', async () => {
    const { conversation, ended } = await start(LIMITED)
    const [outer] = jobIds((await conversation.bash('( sleep 30 & sleep 0.3; echo outer ) & echo now')).text)
    const { text } = await ended(outer!)
    expect(text).toMatch(/; deadline in 1\.\d+s\n/)
    expect((await ended(jobIds(text)[0]!)).detail).toBe('Command timed out after 2 seconds')
  })

  it('stops a command that hits it together with its children', async () => {
    const { conversation, cwd } = await start({ ...LIMITED, autoBackgroundMs: 0 })
    const { text } = await conversation.bash(`${NESTED}; sleep 30`, { timeout: 0 })
    expect(text).toContain('[Command timed out after 2 seconds]')
    await sleep(1_500)
    const after = size(cwd, 'inner')
    await sleep(500)
    expect(size(cwd, 'inner')).toBe(after)
  })

  it('holds for a child the host refused as a job', async () => {
    const { conversation, cwd } = await start(LIMITED)
    const { text } = await conversation.bash('for i in $(seq 1 14); do (while :; do echo t >> "t$i"; sleep 0.2; done) & done; echo now')
    expect(text).toMatch(/- no job id — .*; deadline in/)
    await sleep(4_000)
    const sizes = () => Array.from({ length: 14 }, (_, i) => size(cwd, `t${i + 1}`))
    const after = sizes()
    await sleep(600)
    expect(sizes()).toEqual(after)
  })
})

describe('where the command itself runs', () => {
  const LEAVES_ONE = '(sleep 0.4; echo LATE) & echo now'

  it('one started in the background names its children in its own output', async () => {
    const { conversation, ended } = await start()
    const output = await conversation.jobOutput(await conversation.bash(LEAVES_ONE, { async: true }))
    expect(output).toMatch(/^now\nStill running:\n- job bash-/)
    expect((await ended(jobIds(output)[0]!)).text).toBe('LATE\n')
  })

  it('in the persistent shell, twice', async () => {
    const { conversation, ended } = await start({ autoBackgroundMs: 0 })
    for (const _ of [1, 2]) {
      const [id] = jobIds((await conversation.bash(LEAVES_ONE)).text)
      expect((await ended(id!)).text).toBe('LATE\n')
    }
  })
})

it('past the host\'s job limit a child still runs, and the result says it has no id', async () => {
  const { conversation, cwd, live } = await start()
  const { text }: CallResult = await conversation.bash('for i in $(seq 1 14); do (sleep 1; echo $i >> ran) & done; echo now')
  const without = text.split('\n').filter(line => line.startsWith('- no job id — ')).length
  expect(live()).toHaveLength(jobIds(text).length)
  expect(without).toBeGreaterThan(0)
  expect(jobIds(text).length + without).toBe(14)
  await expect.poll(() => fs.existsSync(path.join(cwd, 'ran')) ? fs.readFileSync(path.join(cwd, 'ran'), 'utf8').trim().split('\n').length : 0, { timeout: 8_000 }).toBe(14)
})
