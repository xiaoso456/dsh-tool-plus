/**
 * The host end of the settings page's RPC channel: `POST /tool-plus/<endpoint>`
 * with the official Connection envelope (`{ type: 'client-request', rpcId,
 * method, payload }`). This module is transport only — who may call, what a
 * request looks like, how an answer is wrapped. Which endpoints exist is the
 * caller's business: every feature hands in its own table (`endpoints.ts`).
 *
 * **Why it registers its own route instead of calling `connection.rpc.handle`.**
 * `HostConnectionService.rpc` registers through `owner = this.ctx`, whose row
 * declares `inject = ['credentials']` only. The web server is mounted on another
 * branch of the context tree, so the call dies with `cannot get property
 * "webServer" without inject`, caught nowhere, and every round trip is answered
 * 405 by the static fallback (verified on 0.1.5-rc.1 and 0.1.7-rc.1). Official
 * host plugins register the prefix route themselves (`host/open-in-app`), and so
 * do we; the envelope is the published one, mirrored by
 * `src/client/web-connection-rpc.ts`.
 *
 * **Who may call.** The endpoints report local paths and edit files under the
 * user's DSH home, so only this machine's user may reach them. `auth:
 * 'required'` makes the web server answer 401 to anyone unauthenticated, and the
 * owner check answers 403 to everyone who arrived over a paired route.
 *
 * **Why a child row.** `webServer` is mounted after this plugin applies, and a
 * `ctx.inject(['webServer'], cb)` callback never fires for such a late service.
 * A row with a static `inject` list waits for it, and on a CLI-only deployment
 * simply never applies.
 * @module @xiaoso/dsh-tool-plus/host/rpc/route
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { TOOL_PLUS_RPC_CHANNEL } from '../../rpc/channel.ts'
import { runtimeLogger } from '../../tools/shared/logger.ts'
import { answerRpc, type RpcEndpoints } from './endpoints.ts'

/** Structural view of a host web route (no build-time coupling to its package). */
interface WebServerLike {
  register(route: {
    kind: 'prefix'
    path: string
    /** Web-server authentication rule; `required` admits only an authenticated peer. */
    auth?: 'required'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerLike) => void | Promise<void>
  }): () => void
}

/** The authenticated peer the web server passes to an admitted route handler. */
interface PeerLike {
  /** `owner` = this machine's user; anything else arrived over a paired route. */
  readonly principal: { readonly kind: string }
}

/** Cap on one request body; every legitimate payload here is far smaller. */
const MAX_BODY_BYTES = 1024 * 1024

/** Write one JSON response (official host-plugin idiom). */
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(body)
}

/** One `server-response` envelope carrying a failure, in the published shape. */
function errorEnvelope(rpcId: string, code: string, message: string): unknown {
  return { type: 'server-response', rpcId, result: { ok: false, error: { code, message, details: {} } } }
}

/** Read a capped request body, or undefined when it exceeds the cap. */
async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > MAX_BODY_BYTES) return undefined
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** Narrow a parsed body to the client-request envelope (published schema). */
function clientRequest(body: unknown): { rpcId: string; method: string; payload: unknown } | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const { type, rpcId, method, payload } = body as Record<string, unknown>
  if (type !== 'client-request' || typeof rpcId !== 'string' || typeof method !== 'string') return undefined
  return { rpcId, method, payload }
}

/** Endpoint path segment(s) after the channel prefix, or undefined when malformed. */
function endpointOf(url: string | undefined): string | undefined {
  const pathname = new URL(String(url), 'http://localhost').pathname
  if (!pathname.startsWith(`${TOOL_PLUS_RPC_CHANNEL}/`)) return undefined
  const endpoint = pathname.slice(TOOL_PLUS_RPC_CHANNEL.length + 1)
  if (endpoint.length === 0 || endpoint.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) return undefined
  return endpoint
}

/** Answer one admitted-or-not HTTP request on the channel. */
export async function serveRpc(
  endpoints: RpcEndpoints,
  req: IncomingMessage,
  res: ServerResponse,
  peer?: PeerLike,
): Promise<void> {
  if (peer?.principal.kind !== 'owner') {
    res.writeHead(403, { 'cache-control': 'no-store' }).end('forbidden')
    return
  }
  if (req.method !== 'POST') {
    res.statusCode = 405
    res.setHeader('allow', 'POST')
    res.end()
    return
  }
  if ((req.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    sendJson(res, 415, errorEnvelope('invalid-request', 'gateway/bad-request', 'content type must be application/json'))
    return
  }
  const raw = await readBody(req)
  let parsed: unknown
  try {
    parsed = raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    sendJson(res, 400, errorEnvelope('invalid-request', 'gateway/bad-request', 'body is not JSON'))
    return
  }
  const message = clientRequest(parsed)
  if (message === undefined) {
    sendJson(res, 400, errorEnvelope('invalid-request', 'gateway/bad-request', 'invalid client-request message'))
    return
  }
  const endpoint = endpointOf(req.url)
  if (endpoint === undefined) {
    sendJson(res, 404, errorEnvelope(message.rpcId, 'gateway/bad-request', 'unknown tool-plus endpoint'))
    return
  }
  if (message.method !== endpoint) {
    sendJson(res, 200, errorEnvelope(
      message.rpcId,
      'gateway/bad-request',
      `method ${JSON.stringify(message.method)} does not match endpoint ${JSON.stringify(endpoint)}`,
    ))
    return
  }
  sendJson(res, 200, { type: 'server-response', rpcId: message.rpcId, result: await answerRpc(endpoints, endpoint, message.payload) })
}

/**
 * Serve `endpoints` on the channel for as long as `ctx` lives. Without a web
 * server nothing happens; a refused registration is logged, because the page
 * would otherwise only show failing calls.
 */
export function installRpcRoute(ctx: Context, endpoints: RpcEndpoints): void {
  ctx.plugin({
    name: 'tool-plus-rpc',
    inject: ['webServer'],
    apply: (rowCtx: Context): void => {
      const server = (rowCtx as unknown as { webServer: WebServerLike }).webServer
      rowCtx.effect(() => {
        try {
          const dispose = server.register({
            kind: 'prefix',
            path: TOOL_PLUS_RPC_CHANNEL,
            auth: 'required',
            handler: (req, res, peer) => serveRpc(endpoints, req, res, peer),
          })
          runtimeLogger().info(`tool-plus RPC live on ${TOOL_PLUS_RPC_CHANNEL}`)
          return dispose
        } catch (error) {
          runtimeLogger().warn(`tool-plus RPC unavailable: ${error instanceof Error ? error.message : String(error)}`)
          return () => {}
        }
      }, 'tool-plus rpc route')
    },
  })
}
