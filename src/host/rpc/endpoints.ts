/**
 * How a feature offers RPC endpoints: a table of names to handlers.
 *
 * A handler gets the raw payload, narrows it, and returns the value. It throws
 * to refuse: {@link RpcBadRequest} when the request itself is wrong, anything
 * else for a failure on our side. Envelopes, authentication and unknown names
 * are the route's business (`route.ts`).
 * @module @xiaoso/dsh-tool-plus/host/rpc/endpoints
 */

import type { ConnectionRpcHandler } from '@deepseek-ai/dsh-client-connection'

export type RpcEndpoints = Readonly<Record<string, (payload: unknown) => unknown>>

/** Result shape of one Connection RPC call (official gateway contract). */
export type RpcResult = Awaited<ReturnType<ConnectionRpcHandler>>

/** The caller sent something the endpoint cannot act on. */
export class RpcBadRequest extends Error {}

/** A payload as a plain object, or undefined when it is not one. */
export function asRecord(payload: unknown): Record<string, unknown> | undefined {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : undefined
}

function failure(code: 'internal' | 'bad-request', message: string): RpcResult {
  return { ok: false, error: { code, message, details: code === 'bad-request' ? { issues: [] } : {} } } as RpcResult
}

/** Run one endpoint. Never throws: every outcome is a result the page can show. */
export async function answerRpc(endpoints: RpcEndpoints, endpoint: string, payload: unknown): Promise<RpcResult> {
  if (!Object.hasOwn(endpoints, endpoint)) return failure('bad-request', `Unknown tool-plus endpoint: ${endpoint}`)
  try {
    return { ok: true, value: await endpoints[endpoint]!(payload) }
  } catch (error) {
    return failure(
      error instanceof RpcBadRequest ? 'bad-request' : 'internal',
      error instanceof Error ? error.message : String(error),
    )
  }
}
