/** Rules for the browser half that no type checks: dictionaries, theme tokens, switch rows. */
import { describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import('../support/card-primitives.ts'))
vi.mock('../../src/client/tooltip.tsx', () => ({ InfoTip: () => null, ClippedText: () => null }))

import * as settingsPage from '../../src/client/locales.ts'
import { ToggleRow } from '../../src/client/rows.tsx'
import * as cards from '../../src/web/client/labels.ts'

const ROOT = path.join(import.meta.dirname, '..', '..')

describe.each([['settings page', settingsPage], ['tool cards', cards]])('%s dictionary', (_name, { zh, en }) => {
  it('has every key in both languages, with the same placeholders', () => {
    const shape = (dictionary: Record<string, string>) => Object.fromEntries(
      Object.entries(dictionary).map(([key, text]) => [key, text.trim() === '' ? 'empty' : [...new Set(text.match(/\{\w+\}/g))].sort().join()]),
    )
    expect(shape(en)).toEqual(shape(zh))
  })
})

/** Theme tokens named in the sources under `directory`. */
function tokens(directory: string, found = new Set<string>()): Set<string> {
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(tsx?|css)$/.test(entry.name)) continue
    for (const [token] of fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8').matchAll(/--dsw-[a-z0-9]+(?:-[a-z0-9]+)+(?![a-z0-9-])/g)) found.add(token)
  }
  return found
}

// A token the theme does not define silently voids the whole CSS declaration.
it('uses only theme tokens the host itself uses', () => {
  const scope = path.join(ROOT, 'node_modules', '@deepseek-ai')
  // Defined by the theme package, which is not installed here; checked against dsh 0.3.0.
  const known = new Set(['--dsw-alias-bg-mask-3', '--dsw-alias-settings-card-fill', '--dsw-shadow-lv1-blur', '--dsw-static-neutral-bluish-50'])
  for (const name of fs.readdirSync(scope).filter(name => name.startsWith('dsh-client-'))) tokens(path.join(scope, name, 'src'), known)
  const used = tokens(path.join(ROOT, 'src', 'web'), tokens(path.join(ROOT, 'src', 'client')))
  expect(used.size).toBeGreaterThan(20)
  expect([...used].filter(token => !known.has(token))).toEqual([])
})

// A <label for> on the title would make a click on the text flip the switch.
it('names a switch without making its title clickable', () => {
  const control = { field: 'webCards', labelKey: 'webCards', hintKey: 'webCardsHint', checked: true, overridden: false }
  const html = renderToStaticMarkup(createElement(ToggleRow as never, { t: (key: string) => key, control, disabled: false, onToggle: () => {}, onReset: () => {} } as never))
  expect(html).not.toContain('<label')
  expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*aria-labelledby="[^"]+"/)
})
