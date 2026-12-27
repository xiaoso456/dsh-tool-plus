/**
 * The directory a session's commands start in.
 *
 * It follows the commands, which may overlap: one that neither named a directory
 * nor left the one it began in changes nothing, and of the others the latest call
 * decides, whichever ends last. So it ends up where it would have, had they run
 * one by one.
 * @module @xiaoso/dsh-tool-plus/bash/session-directory
 */
import * as path from 'node:path'

const isSame = (a: string, b: string): boolean => path.relative(a, b) === ''

export class SessionDirectory {
  #current: string
  #calls = 0
  /** The latest call that decided it. */
  #decidedBy = 0

  constructor(start: string) {
    this.#current = start
  }

  get current(): string {
    return this.#current
  }

  /** Enter a call; the result takes where its command ended, and whether the call named a directory. */
  enter(): (endedIn: string, named: boolean) => void {
    const call = ++this.#calls
    const began = this.#current
    return (endedIn, named) => {
      if (call < this.#decidedBy || (!named && isSame(began, endedIn))) return
      this.#decidedBy = call
      this.#current = endedIn
    }
  }
}
