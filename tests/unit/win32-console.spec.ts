/**
 * The hidden console is optional and set up while the plugin loads, so nothing about it may throw.
 * The real entry point is not called: on Windows it would give the test process a console.
 */
import { expect, it } from 'vitest'
import { installHiddenHostConsole, loadHostConsoleCall } from '../../src/host/win32-console.ts'

const missing = () => { throw new Error('MODULE_NOT_FOUND') }
const returning = (outcome: string) => () => ({ hideHostConsole: () => outcome })

it.each<[string, NodeJS.Platform, () => unknown, string]>([
  ['another platform', 'linux', returning('allocated'), 'not-windows'],
  ['a helper that worked', 'win32', returning('allocated'), 'allocated'],
  ['a host that already has a console', 'win32', returning('console-present'), 'console-present'],
  ['no helper installed', 'win32', missing, 'native-unavailable'],
  ['a helper without the export', 'win32', () => ({}), 'native-unavailable'],
  ['a helper that crashes', 'win32', () => ({ hideHostConsole: missing }), 'native-unavailable'],
  ['a helper from another version', 'win32', returning('console-hidden'), 'native-unavailable'],
])('%s', (_case, platform, helper, outcome) => {
  expect(installHiddenHostConsole(platform, loadHostConsoleCall(helper))).toBe(outcome)
})
