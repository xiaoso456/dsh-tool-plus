/**
 * The settings page's RPC endpoints, driven through the real route: who may
 * call, how a refusal looks, and what each feature does with a good or a
 * half-formed request.
 * @module tests
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bashInitEndpoints } from '../../src/host/rpc/bash-init.ts'
import { commandEndpoints } from '../../src/host/rpc/commands.ts'
import type { RpcEndpoints } from '../../src/host/rpc/endpoints.ts'
import { presetEndpoints, type PresetHost } from '../../src/host/rpc/presets.ts'
import { serveRpc } from '../../src/host/rpc/route.ts'
import { DEFAULT_INIT_SCRIPT } from '../../src/tools/bash/init-script.ts'
import { commandSettingsPath } from '../../src/tools/bash/command-config.ts'

const OWNER = { principal: { kind: 'owner' } }

/** One HTTP round trip against the route handler. */
async function post(endpoints: RpcEndpoints, endpoint: string, body: unknown, peer: typeof OWNER | null = OWNER, method = 'POST') {
  const req = Object.assign(Readable.from([typeof body === 'string' ? body : JSON.stringify(body)]), {
    method,
    url: `/tool-plus/${endpoint}`,
    headers: { 'content-type': 'application/json' },
  })
  const out = { status: 200, body: '' }
  const res = {
    setHeader: () => {},
    writeHead(status: number) { out.status = status; return res },
    set statusCode(status: number) { out.status = status },
    end: (text = '') => { out.body = text },
  }
  await serveRpc(endpoints, req as never, res as never, peer ?? undefined)
  return out
}

/** Call an endpoint the way the page does and return the result part of the envelope. */
async function call(endpoints: RpcEndpoints, endpoint: string, payload: unknown): Promise<any> {
  const { body } = await post(endpoints, endpoint, { type: 'client-request', rpcId: '1', method: endpoint, payload })
  return JSON.parse(body).result
}

const BAD_REQUEST = { ok: false, error: { code: 'bad-request' } }

describe('the route', () => {
  const handler = vi.fn(() => 'pong')
  const endpoints: RpcEndpoints = { ping: handler }
  const request = { type: 'client-request', rpcId: '1', method: 'ping', payload: {} }

  beforeEach(() => handler.mockClear())

  it('serves only the owner of this machine', async () => {
    expect((await post(endpoints, 'ping', request, { principal: { kind: 'paired' } })).status).toBe(403)
    expect((await post(endpoints, 'ping', request, null)).status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
    expect((await post(endpoints, 'ping', request)).status).toBe(200)
  })

  it('refuses anything that is not a well-formed request for a known endpoint', async () => {
    expect((await post(endpoints, 'ping', request, OWNER, 'GET')).status).toBe(405)
    expect((await post(endpoints, 'ping', 'not json')).status).toBe(400)
    expect((await post(endpoints, 'ping', { method: 'ping' })).status).toBe(400)
    expect((await post(endpoints, '../ping', request)).status).toBe(404)
    expect(JSON.parse((await post(endpoints, 'pong', request)).body).result.ok).toBe(false)
    expect(await call(endpoints, 'toString', {})).toMatchObject(BAD_REQUEST)
    expect(handler).not.toHaveBeenCalled()
  })

  it('turns a throwing endpoint into an error the page can show', async () => {
    expect(await call({ boom: async () => { throw new Error('disk full') } }, 'boom', {}))
      .toMatchObject({ ok: false, error: { code: 'internal', message: 'disk full' } })
  })
})

describe('preset endpoints', () => {
  const done = { ok: true, changed: true, changes: [] }
  const host = {
    list: vi.fn(async () => ({ presets: [], templates: [], writable: true })),
    apply: vi.fn(async () => done),
    compare: vi.fn(async () => ({}) as never),
  } satisfies PresetHost

  beforeEach(() => vi.clearAllMocks())

  it('never lets a half-formed request reach the profile', async () => {
    const endpoints = presetEndpoints(host)
    for (const [endpoint, payload] of [
      ['presets/apply', { id: 'a', action: 'reset' }],
      ['presets/apply', { action: 'upgrade' }],
      ['presets/apply', { id: 'a', action: 'align', templateId: '' }],
      ['presets/compare', { presetId: 'a' }],
      ['presets/compare', ['a', 'b']],
    ] as const) {
      expect(await call(endpoints, endpoint, payload), JSON.stringify(payload)).toMatchObject(BAD_REQUEST)
    }
    expect(host.apply).not.toHaveBeenCalled()
    expect(host.compare).not.toHaveBeenCalled()
  })

  it('forwards a valid action with its template', async () => {
    expect(await call(presetEndpoints(host), 'presets/apply', { id: 'a', action: 'align', templateId: 'b' }))
      .toEqual({ ok: true, value: done })
    expect(host.apply).toHaveBeenCalledWith('a', 'align', 'b')
  })
})

describe('endpoints that keep files under $DSH_HOME', () => {
  const originalHome = process.env.DSH_HOME
  let home: string

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-plus-rpc-'))
    process.env.DSH_HOME = home
  })

  afterEach(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })

  it('init script: default, saved copy, and back', async () => {
    const endpoints = bashInitEndpoints(() => true)
    const script = path.join(home, 'tool-plus', 'bash-init.sh')
    const builtIn = { ok: true, value: { source: 'default', exists: false, content: DEFAULT_INIT_SCRIPT } }

    expect(await call(endpoints, 'bash/initStatus', {})).toMatchObject(builtIn)
    // Saving answers with the state after the write: one round trip for the dialog.
    expect(await call(endpoints, 'bash/initSave', { content: 'export A=1' }))
      .toMatchObject({ ok: true, value: { source: 'user', exists: true, content: 'export A=1' } })
    expect(fs.readFileSync(script, 'utf8')).toBe('export A=1')
    expect(await call(endpoints, 'bash/initSave', { content: 1 })).toMatchObject(BAD_REQUEST)
    expect(await call(endpoints, 'bash/initReset', {})).toMatchObject(builtIn)
    expect(fs.existsSync(script)).toBe(false)
  })

  it('init script: a trial run returns what the script printed, nothing else', async () => {
    const { value } = await call(bashInitEndpoints(() => true), 'bash/initTest', { content: 'echo hello-from-script' })
    expect(value.exitCode).toBe(0)
    expect(value.output.trim()).toBe('hello-from-script')
  }, 30_000)

  // 「恢复默认」 on a command with no override once rewrote the file and re-probed
  // all 1337 commands: the panel visibly reloaded for a click that did nothing.
  it('command override: a click that changes nothing writes nothing', async () => {
    const apply = async (payload: unknown) => (await call(commandEndpoints(() => resolveConfig({})), 'command/apply', payload)).value
    const saved = () => JSON.parse(fs.readFileSync(commandSettingsPath(), 'utf8')).commands

    expect(await apply({ name: 'bc', mode: 'builtin' })).toEqual({ ok: true, changed: false })
    expect(fs.existsSync(commandSettingsPath())).toBe(false)

    expect(await apply({ name: 'bc', mode: 'system' })).toEqual({ ok: true, changed: true })
    expect(saved()).toEqual({ bc: { mode: 'system' } })
    const { mtimeMs } = fs.statSync(commandSettingsPath())
    expect(await apply({ name: 'bc', mode: 'system' })).toEqual({ ok: true, changed: false })
    expect(fs.statSync(commandSettingsPath()).mtimeMs).toBe(mtimeMs)

    expect(await apply({ name: 'bc', mode: 'builtin' })).toEqual({ ok: true, changed: true })
    expect(saved()).toEqual({})

    const program = path.join(home, '2to3.exe')
    expect(await apply({ name: '2to3', mode: 'custom', path: program })).toMatchObject({ ok: false }) // not there yet
    expect(saved()).toEqual({})
    fs.writeFileSync(program, '')
    expect(await apply({ name: '2to3', mode: 'custom', path: program })).toEqual({ ok: true, changed: true })
    expect(saved()).toEqual({ '2to3': { mode: 'custom', path: program } })
  })
})
