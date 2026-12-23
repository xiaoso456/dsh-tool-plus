/**
 * The one RPC channel between the settings page and the host.
 *
 * The host serves it as a `webServer` prefix route (`host/rpc/route.ts`), the
 * page calls it through `client/web-connection-rpc.ts`. What travels on it is
 * described per feature by the sibling modules; both halves import those, so an
 * endpoint name or a payload shape exists once.
 *
 * Channel names must match `/^\/[A-Za-z0-9._~-]+$/`, and `/api` is reserved.
 * @module @xiaoso/dsh-tool-plus/rpc/channel
 */

export const TOOL_PLUS_RPC_CHANNEL = '/tool-plus'
