/**
 * An action that runs once at a time, for buttons whose click starts something
 * slow. A disabled button is not enough: it is disabled only by the next render,
 * and a second click can come before that.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useRef, useState } from 'react'

/**
 * @param action - what a click starts.
 * @returns `run`, which does nothing and gives undefined while an earlier run is
 *   still going, and `running`, which is true until that run has ended.
 */
export function useSingleFlight<T>(action: () => Promise<T>): { run: () => Promise<T | undefined>; running: boolean } {
  const busy = useRef(false)
  const [running, setRunning] = useState(false)
  const run = useCallback(async (): Promise<T | undefined> => {
    if (busy.current) return undefined
    busy.current = true
    setRunning(true)
    try {
      return await action()
    } finally {
      busy.current = false
      setRunning(false)
    }
  }, [action])
  return { run, running }
}
