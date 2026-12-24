/**
 * What the settings surfaces need from the page itself: their style sheets,
 * the way the user is operating it, and which parts take no input.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useInsertionEffect, useLayoutEffect, type RefObject } from 'react'

/** Put a style sheet on the page; a hot reload replaces the one it finds. */
function injectStylesheet(id: string, css: string): void {
  if (typeof document === 'undefined') return
  const existing = document.querySelector(`style[data-plugin-css="${id}"]`)
  if (existing !== null) {
    if (existing.textContent !== css) existing.textContent = css
    return
  }
  const tag = document.createElement('style')
  tag.dataset.plugin = '@xiaoso/dsh-tool-plus'
  tag.dataset.pluginCss = id
  tag.textContent = css
  document.head.appendChild(tag)
}

/** Have a style sheet in place before the component is first drawn or measured. */
export function useStylesheet(id: string, css: string): void {
  useInsertionEffect(() => { injectStylesheet(id, css) }, [id, css])
}

/** Whether the user asked the system to skip non-essential motion. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Keep the keyboard and screen readers out of a collapsed part.
 *
 * Written as a DOM property: React knows `inert` only from version 19 on, and
 * 18 drops the boolean without a word.
 */
export function useInert(ref: RefObject<HTMLElement | null>, inert: boolean): void {
  useLayoutEffect(() => {
    if (ref.current !== null) ref.current.inert = inert
  }, [ref, inert])
}

let pointerTracked = false

/**
 * Note on `<html data-tp-pointer>` that the last action came from a pointer.
 *
 * `:focus-visible` cannot tell: a text box always matches it, so a row clicked
 * with the mouse would look like one reached with the keyboard.
 */
export function useInputModality(): void {
  useLayoutEffect(() => {
    if (pointerTracked) return
    pointerTracked = true
    const root = document.documentElement
    document.addEventListener('pointerdown', () => { root.dataset.tpPointer = '' }, true)
    document.addEventListener('keydown', (event) => {
      // Only keys that move the focus count; typing and moving the caret do not.
      const inText = event.target instanceof HTMLTextAreaElement || (event.target instanceof HTMLInputElement && event.target.type === 'text')
      if (event.key === 'Tab' || event.key === 'Escape' || (event.key.startsWith('Arrow') && !inText)) delete root.dataset.tpPointer
    }, true)
  }, [])
}
