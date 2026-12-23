/**
 * Our cards replace the host's rows by registering in the same slot at a lower
 * priority. Run against the host's real slot registry, so an upgrade that
 * changes the rule fails here rather than in the interface.
 */
import { afterEach, expect, it, vi } from 'vitest'
// The package root is host-side only and its `/client` build needs a window, so take the source entry.
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots/src/client/index.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import('../support/card-primitives.ts'))

import { CARD_ROWS, registerToolCards } from '../../src/web/client/registerToolCards.ts'
import { CARD_TAKEOVER_PRIORITY, CARD_TOOL_KEYS } from '../../src/web/contract.ts'

const SLOT = 'tool.call.toolview'
const HOST_KEYS = ['bash', 'read', 'write', 'edit', 'grep', 'glob']
const hostRow = () => null

/** The host's registry with its own rows in place, and our cards registered over them. */
function mount(before: (core: SlotCore) => void = () => {}) {
  const core = new SlotCore()
  core.register({ name: 'root', children: { [SLOT]: { kind: 'keyed', scope: 'session' } } } as never, (() => null) as never)
  for (const key of HOST_KEYS) core.register({ name: SLOT, key, priority: 0 } as never, hostRow as never)
  before(core)

  let settings: { webCards?: boolean } | undefined
  let notify = () => {}
  registerToolCards({
    effect: (run: () => unknown) => run(),
    locale: { register: () => () => {} },
    configForms: { get: () => ({ getSnapshot: () => ({ value: settings }), subscribe: (listener: () => void) => { notify = listener; return () => {} } }) },
    slots: {
      inject: (_key: string, run: () => Array<() => void>) => { const disposers = run(); return () => disposers.forEach(dispose => dispose()) },
      register: (options: unknown, row: unknown) => core.register(options as never, row as never),
      entriesOfSlot: (key: string) => core.entriesOfSlot(key),
    },
  } as never)
  return {
    core,
    set: (value: typeof settings) => { settings = value; notify() },
    drawn: () => Object.fromEntries(core.entriesOfSlot(SLOT).map(entry => [entry.options.key, entry.component as unknown])),
  }
}

const ours = Object.fromEntries(CARD_ROWS)
const theirs = Object.fromEntries(HOST_KEYS.map(key => [key, hostRow]))
const other = () => null

afterEach(() => { vi.restoreAllMocks() })

it('every tool gets our card, and the switch gives the host\'s rows back', () => {
  const { drawn, set } = mount()
  expect(Object.keys(ours).sort()).toEqual([...CARD_TOOL_KEYS].sort())
  expect(drawn()).toEqual(ours)
  set({ webCards: false })
  expect(drawn()).toEqual(theirs)
  set({})
  set({})
  expect(drawn()).toEqual(ours)
})

it('a crashing card falls back to the host\'s row', () => {
  const { core, drawn } = mount()
  const entry = core.entries(SLOT).find(candidate => candidate.component === (ours.read as unknown))!
  core.reportEntryError(SLOT, entry, new Error('row crashed'), { abdicate: true })
  expect(drawn()).toEqual({ ...ours, read: hostRow })
})

it('a cell another plugin holds costs that one card, with a message', () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const taken = (priority: number) => (core: SlotCore) => { core.register({ name: SLOT, key: 'write', priority } as never, other as never) }

  expect(mount(taken(CARD_TAKEOVER_PRIORITY)).drawn()).toEqual({ ...ours, write: other })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"write"'))
  expect(error).not.toHaveBeenCalled()

  expect(mount(taken(CARD_TAKEOVER_PRIORITY - 1)).drawn()).toEqual({ ...ours, write: other })
  expect(error).toHaveBeenCalledWith(expect.stringContaining('write'))
})
