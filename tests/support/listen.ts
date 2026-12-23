import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Ports above 1023 that `fetch` refuses to contact (WHATWG "bad ports"). The
 * system hands them out like any other, so a server bound to port 0 would
 * now and then be unreachable.
 */
const BLOCKED_PORTS = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

/** Listen on `port`, or on a free port `fetch` can reach, and return the port. */
export async function listen(server: Server, port = 0, host = '127.0.0.1'): Promise<number> {
  for (;;) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const bound = (server.address() as AddressInfo).port
    if (port !== 0 || !BLOCKED_PORTS.has(bound)) return bound
    await new Promise(resolve => server.close(resolve))
  }
}
