/**
 * Where unsaved input waits while the settings page is not mounted: the tab's
 * sessionStorage. Without storage (disabled, full) the page still works, it
 * only forgets on leaving, so every failure reads as "nothing there".
 * @module @xiaoso/dsh-tool-plus/client
 */

/** @returns the stored value, null when there is none, undefined when it cannot be understood. */
export function readSession(key: string): unknown {
  let text: string | null
  try {
    text = window.sessionStorage.getItem(key)
  } catch {
    return null
  }
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Store a value, or remove what is there with null. */
export function writeSession(key: string, value: unknown): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key)
    else window.sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The input still lives in memory for as long as the page is mounted.
  }
}
