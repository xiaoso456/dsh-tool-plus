/** The pool of shells kept ready. It only ever calls `abort()` on them, so these are stand-ins. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Shell } from '@oh-my-pi/pi-natives'
import { WarmShellPool, type WarmShellPoolOptions } from '../../src/tools/bash/warm-shell.ts'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const settle = () => vi.advanceTimersByTimeAsync(0)
const newShell = () => ({ abort: vi.fn(async () => undefined) }) as unknown as Shell

function poolOf(count: number, options: Partial<WarmShellPoolOptions> = {}) {
  const create = vi.fn(async () => newShell())
  return { create, pool: new WarmShellPool({ count, ttlMs: 0, create, ...options }) }
}

it('hands every shell out once and only creates the missing ones', async () => {
  const { pool, create } = poolOf(2)
  // Parallel bash calls all ask for a refill.
  for (let i = 0; i < 3; i++) pool.ensureFilled()
  await settle()
  expect(create).toHaveBeenCalledTimes(2)

  const leased = [pool.acquire(), pool.acquire()]
  expect(new Set(leased).size).toBe(2)
  expect(leased).not.toContain(undefined)
  expect(pool.acquire()).toBeUndefined()

  pool.ensureFilled()
  await settle()
  expect(leased).not.toContain(pool.acquire())
  expect(create).toHaveBeenCalledTimes(4)
})

it('ends shells nobody used in time, and does not replace them unasked', async () => {
  const { pool, create } = poolOf(2, { ttlMs: 1_000 })
  pool.ensureFilled()
  await settle()
  const shells = await Promise.all(create.mock.results.map(result => result.value as Promise<Shell>))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(pool.stats).toEqual({ idle: 0, creating: 0 })
  for (const shell of shells) expect(shell.abort).toHaveBeenCalledOnce()
})

it('ends a shell that is ready only after the pool was closed', async () => {
  let ready!: (shell: Shell) => void
  const { pool } = poolOf(1, { create: () => new Promise<Shell>((resolve) => { ready = resolve }) })
  pool.ensureFilled()
  await settle()
  pool.dispose()
  const late = newShell()
  ready(late)
  await settle()
  expect(late.abort).toHaveBeenCalledOnce()
  expect(pool.acquire()).toBeUndefined()
})

it('reports a shell that could not be created and tries again on the next refill', async () => {
  const onError = vi.fn()
  const { pool, create } = poolOf(1, { onError })
  create.mockRejectedValueOnce(new Error('boom'))
  pool.ensureFilled()
  await settle()
  expect(onError).toHaveBeenCalledOnce()
  pool.ensureFilled()
  await settle()
  expect(pool.stats).toEqual({ idle: 1, creating: 0 })
})
