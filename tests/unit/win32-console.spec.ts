/**
 * The hidden console is optional and set up while the plugin loads, so nothing about it may throw.
 * The real entry point is not called: on Windows it would give the test process a console.
 */
import { expect, it } from 'vitest'
import { en, zh } from '../../src/client/locales.ts'
import { hiddenConsoleView } from '../../src/client/native-status-text.ts'
import { hiddenConsoleStatus, installHiddenHostConsole, loadHostConsoleCall, type HiddenConsoleOutcome } from '../../src/host/win32-console.ts'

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

// A failed download of the package shows nowhere else, so the settings page must not call it fine.
it.each<[string, HiddenConsoleOutcome, string | null, object, 'ok' | 'error' | undefined]>([
  ['another system', 'not-windows', null, { status: 'not-needed' }, undefined],
  ['a working helper', 'allocated', '0.1.0', { status: 'active', version: '0.1.0' }, 'ok'],
  ['a host with its own console', 'console-present', '0.1.0', { status: 'active', version: '0.1.0' }, 'ok'],
  ['a package that was never installed', 'native-unavailable', null, { status: 'failed', reason: 'package-missing' }, 'error'],
  ['a package that did not load', 'native-unavailable', '0.1.0', { status: 'failed', reason: 'not-loaded' }, 'error'],
  ['a console the system refused', 'alloc-failed', '0.1.0', { status: 'failed', reason: 'alloc-failed' }, 'error'],
])('the settings page on %s', (_case, outcome, version, status, tone) => {
  const actual = hiddenConsoleStatus(outcome, version)
  expect(actual).toEqual(status)
  for (const locale of [zh, en]) {
    const view = hiddenConsoleView(key => locale[key], actual)
    expect(view.tone).toBe(tone)
    expect(view.problem !== undefined).toBe(tone === 'error')
  }
})
