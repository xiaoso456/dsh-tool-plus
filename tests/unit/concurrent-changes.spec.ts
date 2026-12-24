/**
 * Changes to one file from several conversations at once. The host runs the calls
 * of one message in order but knows nothing about other conversations and
 * subagents, so each change must wait for the ones before it and build on them.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { acquireFileLock } from '@oh-my-pi/pi-utils/file-lock'
import { openArchive } from '@oh-my-pi/pi-utils/ar'
import { describe, expect, it } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { createFileMutations } from '../../src/tools/bridge/file-mutations.ts'
import { executeAstEditTool } from '../../src/tools/ast-edit/adapter/index.ts'
import { executeEditTool } from '../../src/tools/edit/adapter/index.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { settleAstEdit } from '../../src/tools/ast-edit/adapter/settle.ts'
import { executeWriteTool } from '../../src/tools/write/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const WRITERS = Array.from({ length: 8 }, (_, index) => index)
const at = (dir: string, name: string) => fs.readFileSync(path.join(dir, name), 'utf8')
/** One line per writer, with code nobody touches in between. */
const linesOf = (word: string) => WRITERS.map(index => `const v${index} = '${word}'\nkeep${index}a()\nkeep${index}b()\n`).join('')
const lineOf = (index: number) => index * 3 + 1

/** One replace-mode edit from a conversation of its own. */
const replace = (dir: string, target: string, from: string, to: string, signal?: AbortSignal) =>
  executeEditTool(execFor(dir, signal), resolveConfig({}), { path: target, old_string: from, new_string: to })

/** An `ast_edit`, applied, from a conversation of its own. */
async function rewrite(dir: string, target: string, pat: string, out: string) {
  const exec = execFor(dir)
  await executeAstEditTool(exec, resolveConfig({}), { ops: [{ pat, out }], paths: [target] })
  return settleAstEdit(exec, 'apply', 'as intended')
}

describe('edits from several conversations are all kept', () => {
  type Call = (file: string, from: string, to: string, tag: string, line: number) => object
  const modes: [NonNullable<Config['editMode']>, Call][] = [
    ['replace', (file, from, to) => ({ path: file, old_string: from, new_string: to })],
    ['patch', (file, from, to) => ({ path: file, edits: [{ op: 'update', diff: `@@\n-${from}\n+${to}\n` }] })],
    ['apply_patch', (file, from, to) => ({ input: `*** Begin Patch\n*** Update File: ${file}\n@@\n-${from}\n+${to}\n*** End Patch` })],
    ['sloppy', (file, from, to) => ({ input: `@@:open ${file}\n@@:find\n${from}\n@@:rep\n${to}` })],
    ['hashline', (file, _from, to, tag, line) => ({ input: `[${file}#${tag}]\nPUT ${line}-${line}:\n+${to}` })],
  ]

  it.each(modes)('%s', async (editMode, call) => {
    const dir = tempDir({ 'src/a.ts': linesOf('old') })
    const cfg = resolveConfig({ editMode })
    // Everyone reads the same original first, as subagents given one task do.
    const readers = await Promise.all(WRITERS.map(async () => {
      const exec = execFor(dir)
      const { text } = await executeReadTool(exec, cfg, { path: 'src/a.ts' }, undefined as never)
      return { exec, tag: /#([0-9A-F]{4})\]/.exec(text)?.[1] ?? '' }
    }))
    await Promise.all(readers.map(({ exec, tag }, index) =>
      executeEditTool(exec, cfg, call('src/a.ts', `const v${index} = 'old'`, `const v${index} = 'new'`, tag, lineOf(index)))))
    expect(at(dir, 'src/a.ts')).toBe(linesOf('new'))
  })

  it('however the file is named: by link, by another case, or with its folder left out', async () => {
    const dir = tempDir({ 'src/deep/a.ts': linesOf('old') })
    fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'link'), 'junction') // needs no privilege on Windows
    const names = [path.join(dir, 'src/deep/a.ts'), 'link/deep/a.ts', 'a.ts', process.platform === 'win32' ? 'SRC/Deep/A.ts' : 'src/deep/a.ts']
    await Promise.all(WRITERS.map(index => replace(dir, names[index % names.length]!, `v${index} = 'old'`, `v${index} = 'new'`)))
    expect(at(dir, 'src/deep/a.ts')).toBe(linesOf('new'))
  })

  it('together with the other tools that change part of a file', async () => {
    const cfg = resolveConfig({})
    const editAll = (dir: string) => WRITERS.map(index => replace(dir, 'a.ts', `v${index} = 'old'`, `v${index} = 'new'`))

    const code = tempDir({ 'a.ts': `${linesOf('old')}call(1);\n` })
    await Promise.all([...editAll(code), rewrite(code, 'a.ts', 'call($A)', 'done($A)')])
    expect(at(code, 'a.ts')).toBe(`${linesOf('new')}done(1);\n`)

    const conflicted = tempDir({ 'a.ts': `${linesOf('old')}<<<<<<< HEAD\nours()\n=======\ntheirs()\n>>>>>>> feature\n` })
    const resolver = execFor(conflicted)
    const { text } = await executeReadTool(resolver, cfg, { path: 'a.ts' }, undefined as never)
    await Promise.all([...editAll(conflicted), executeWriteTool(resolver, cfg, { path: `conflict://${/#(\d+)/.exec(text)![1]}`, content: '@theirs' })])
    expect(at(conflicted, 'a.ts')).toBe(`${linesOf('new')}theirs()\n`)
  })
})

describe('archives', () => {
  const add = (dir: string, index: number) => executeWriteTool(execFor(dir), resolveConfig({}), { path: `out/pack.zip:${index}.txt`, content: `${index}` })
  const members = async (dir: string) => (await openArchive(path.join(dir, 'out/pack.zip'))).listDirectory('').map(entry => entry.name).sort()

  it('keep every member added at once, the first one creating the archive', async () => {
    const dir = tempDir()
    await Promise.all(WRITERS.map(index => add(dir, index)))
    expect(await members(dir)).toEqual(WRITERS.map(index => `${index}.txt`))
  })

  it('wait for whoever holds the lock other processes use too', async () => {
    const dir = tempDir()
    await add(dir, 0)
    const lock = await acquireFileLock(path.join(dir, 'out/pack.zip'))
    const pending = add(dir, 1)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(await members(dir)).toEqual(['0.txt'])
    lock.release()
    await pending
    expect(await members(dir)).toEqual(['0.txt', '1.txt'])
  })
})

describe('the queue', () => {
  const { hold } = createFileMutations(resolveConfig({}))
  /** Hold `names` until released; `holding` settles once it is this one's turn. */
  function occupy(dir: string, ...names: string[]) {
    const [started, gate] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const done = hold(names.map(name => path.join(dir, name)), async () => { started.resolve(); await gate.promise })
    return { holding: started.promise, release: async () => { gate.resolve(); await done } }
  }

  it('other files go ahead meanwhile', async () => {
    const dir = tempDir({ 'a.txt': 'old', 'b.txt': 'old' })
    const busy = occupy(dir, 'a.txt')
    await replace(dir, 'b.txt', 'old', 'new')
    expect([at(dir, 'a.txt'), at(dir, 'b.txt')]).toEqual(['old', 'new'])
    await busy.release()
  })

  it('holding a folder holds what is in it, and nothing beside it', async () => {
    const dir = tempDir({ 'src/deep/a.txt': 'old', 'src-gen/b.txt': 'old' })
    const busy = occupy(dir, 'src')
    await busy.holding
    const inside = replace(dir, 'src/deep/a.txt', 'old', 'new')
    await replace(dir, 'src-gen/b.txt', 'old', 'new') // `inside` would have finished by now, had it not waited
    expect([at(dir, 'src/deep/a.txt'), at(dir, 'src-gen/b.txt')]).toEqual(['old', 'new'])
    await busy.release()
    await inside
    expect(at(dir, 'src/deep/a.txt')).toBe('new')
  })

  it('ast_edit looks for matches, and writes them, only once nobody is writing in its scope', async () => {
    const dir = tempDir({ 'src/a.ts': '', 'other/a.ts': 'call(1);\n' }) // src/a.ts: emptied by a write that is not finished yet
    const busy = occupy(dir, 'src/a.ts')
    await busy.holding
    const waiting = rewrite(dir, 'src', 'call($A)', 'done($A)')
    await rewrite(dir, 'other', 'call($A)', 'done($A)') // `waiting` would have searched by now, had it not waited
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'call(1);\n')
    await busy.release()
    expect((await waiting).text).toContain('Applied 1 replacement')
    expect(at(dir, 'src/a.ts')).toBe('done(1);\n')
  })

  it('a cancelled wait changes nothing, and nobody overtakes the change still running', async () => {
    const dir = tempDir({ 'a.txt': 'old', 'b.txt': 'old' })
    const busy = occupy(dir, 'a.txt')
    await busy.holding
    const cancel = new AbortController()
    const cancelled = replace(dir, 'a.txt', 'old', 'cancelled', cancel.signal)
    cancel.abort()
    await expect(cancelled).rejects.toThrow()

    const next = replace(dir, 'a.txt', 'old', 'next')
    await replace(dir, 'b.txt', 'old', 'new') // `next` would have finished by now, had it not waited
    expect(at(dir, 'a.txt')).toBe('old')
    await busy.release()
    await next
    expect(at(dir, 'a.txt')).toBe('next')
  })

  it('a failed change does not block the next one', async () => {
    const dir = tempDir({ 'a.txt': 'old' })
    const [failed, next] = await Promise.allSettled([replace(dir, 'a.txt', 'absent text', 'x'), replace(dir, 'a.txt', 'old', 'new')])
    expect([failed.status, next.status, at(dir, 'a.txt')]).toEqual(['rejected', 'fulfilled', 'new'])
  })

  it('changes that share several files do not wait for each other in a circle', async () => {
    const dir = tempDir({ 'a.txt': 'old', 'b.txt': 'old' })
    const both = (first: string, second: string, from: string, to: string) => executeEditTool(execFor(dir), resolveConfig({}), {
      input: `*** Begin Patch\n*** Update File: ${first}\n@@\n-${from}\n+${to}\n*** Update File: ${second}\n@@\n-${from}\n+${to}\n*** End Patch`,
    })
    await Promise.all([both('a.txt', 'b.txt', 'old', 'mid'), both('b.txt', 'a.txt', 'mid', 'new')])
    expect([at(dir, 'a.txt'), at(dir, 'b.txt')]).toEqual(['new', 'new'])
  })
})
