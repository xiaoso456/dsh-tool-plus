/**
 * `Bun.spawn` via the bun-shim — Node spawn boundary contract.
 *
 * Regression: OMP's pi-utils `ptree` passes `windowsHide: true` to every
 * `Bun.spawn`, but bun-shim used to forward only cwd/env/stdout/stderr and
 * dropped windowsHide. Without a console on the host (DSH desktop), a
 * console-subsystem child can then pop a visible console window.
 *
 * Bun defaults `windowsHide` to true while Node's spawn defaults to false,
 * so omitted must still hide; an explicit `false` is honoured.
 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { bunSpawn } from '../../src/tools/shared/bun-shim.ts'

type NodeSpawn = typeof spawn

class FakeChild extends EventEmitter {
  readonly pid = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly kill = vi.fn(() => true)
}

function invoke(options: Parameters<typeof bunSpawn>[1] = {}) {
  const fakeChild = new FakeChild()
  const spawnImpl = vi.fn(() => fakeChild)
  bunSpawn(['node', '--version'], options, spawnImpl as unknown as NodeSpawn)
  return { spawnImpl, fakeChild }
}

describe('Bun.spawn via bun-shim', () => {
  it('forwards windowsHide: true to node spawn', () => {
    const { spawnImpl } = invoke({ windowsHide: true, stdout: 'pipe', stderr: 'pipe' })

    expect(spawnImpl).toHaveBeenCalledWith(
      'node',
      ['--version'],
      expect.objectContaining({ windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
    )
  })

  it('defaults windowsHide to true like Bun when omitted', () => {
    const { spawnImpl } = invoke({ stdout: 'pipe', stderr: 'pipe' })

    expect(spawnImpl).toHaveBeenCalledWith(
      'node',
      ['--version'],
      expect.objectContaining({ windowsHide: true }),
    )
  })

  it('honours an explicit windowsHide: false', () => {
    const { spawnImpl } = invoke({ windowsHide: false })

    expect(spawnImpl).toHaveBeenCalledWith(
      'node',
      ['--version'],
      expect.objectContaining({ windowsHide: false }),
    )
  })

  it('still forwards cwd and env to node spawn', () => {
    const env = { PATH: 'C:\\fake-bin' }
    const { spawnImpl } = invoke({ cwd: 'C:\\fake-cwd', env })

    expect(spawnImpl).toHaveBeenCalledWith(
      'node',
      ['--version'],
      expect.objectContaining({ cwd: 'C:\\fake-cwd', env }),
    )
  })
})
