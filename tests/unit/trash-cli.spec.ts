/**
 * rmSafe's `rm`: GNU rm semantics (tests/rm/ in coreutils) on top of the recycle bin.
 *
 * Differences by design: the target is the recycle bin, `-i` and friends are
 * accepted but never prompt, and `-v` names only what the user typed because the
 * bin moves a tree in one piece. Every case works in its own temp directory and
 * the bin itself is a fake.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseRmArgs, runTrashCli, type TrashCliDeps } from '../../src/tools/bash/trash-cli.ts'
import { resolveWindowsTempDir } from '../../src/tools/shared/windows-tmp-path.ts'

const IS_WIN32 = process.platform === 'win32'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-trash-cli-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const at = (name: string): string => path.join(dir, name)
const file = (name: string): string => { fs.writeFileSync(at(name), ''); return at(name) }
const folder = (name: string): string => { fs.mkdirSync(path.join(at(name), 'child'), { recursive: true }); return at(name) }

/** Run the CLI against the real file system with a fake recycle bin. */
async function rm(argv: string[], overrides: Partial<TrashCliDeps> = {}) {
  const result = { code: -1, trashed: [] as string[], out: [] as string[], err: '' }
  await runTrashCli(argv, {
    trash: async (paths, options) => {
      // The real package expands patterns unless told not to: `[id]` would take `i` and `d` along.
      if (options?.glob !== false) throw new Error('paths would be expanded a second time')
      result.trashed.push(...paths)
    },
    lstat: async p => fs.promises.lstat(p).then(s => ({ isDirectory: s.isDirectory() }), () => null),
    stat: async p => fs.promises.stat(p).then(s => ({ dev: s.dev, ino: s.ino, isDirectory: s.isDirectory() }), () => null),
    isEmptyDirectory: async p => fs.readdirSync(p).length === 0,
    stdout: line => { result.out.push(line) },
    stderr: line => { result.err += `${line}\n` },
    exit: code => { result.code = code },
    probeRename: async () => null,
    ...overrides,
  })
  return result
}

describe('options', () => {
  it.each([
    [['-rf', 'd'], { recursive: true, force: true, paths: ['d'] }],
    [['-R', '--verbose', '--dir', 'd'], { recursive: true, verbose: true, dir: true }],
    [['-I', 'a', 'b'], { interactive: true, paths: ['a', 'b'] }],
    [['--interactive=never', '--one-file-system', '--preserve-root=all', 'f'], { interactive: true, preserveRoot: true, paths: ['f'] }],
    [['-f', '--', '-weird'], { force: true, paths: ['-weird'] }],
    [[], { error: { kind: 'missing-operand' } }],
    [['-x'], { error: { kind: 'invalid-option', option: 'x' } }],
    [['--unknown'], { error: { kind: 'unrecognized-option', option: '--unknown' } }],
    [['--preserve-root=bad', 'x'], { error: { kind: 'invalid-argument', option: '--preserve-root', value: 'bad' } }],
  ])('%j', (argv, expected) => {
    expect(parseRmArgs(argv)).toMatchObject(expected)
  })

  it('a bad option deletes nothing', async () => {
    expect(await rm(['-x', file('a')])).toMatchObject({ code: 1, trashed: [] })
  })
})

describe('what gets deleted', () => {
  it('files and folders with -r, naming only what was typed', async () => {
    const [d, f] = [folder('d'), file('f')]
    expect(await rm(['-r', '-v', `${d}///`, f])).toMatchObject({
      code: 0,
      trashed: [d, f],
      out: [`removed directory '${d}/'`, `removed '${f}'`],
    })
  })

  it('-d takes empty folders only', async () => {
    fs.mkdirSync(at('empty'))
    expect(await rm(['-d', at('empty')])).toMatchObject({ code: 0, trashed: [at('empty')] })
    for (const flag of ['-d', '-df']) {
      expect(await rm([flag, folder('full')])).toMatchObject({ code: 1, trashed: [], err: expect.stringContaining('Directory not empty') })
    }
  })

  it('a file named with a trailing slash is not a folder', async () => {
    const f = `${file('f')}/`
    expect(await rm([f])).toMatchObject({ code: 1, trashed: [], err: expect.stringContaining(`'${f}': Not a directory`) })
    expect(await rm(['-f', f])).toMatchObject({ code: 0, trashed: [], err: '' })
  })

  it('nothing to delete is fine under -f only', async () => {
    expect(await rm(['-f'])).toMatchObject({ code: 0, trashed: [], err: '' })
    expect(await rm([])).toMatchObject({ code: 1, err: expect.stringContaining('missing operand') })
  })

  it('a name that looks like a pattern is only a name', async () => {
    const names = ['[id]', '{a,b}', '!x'].map(folder)
    expect(await rm(['-rf', ...names])).toMatchObject({ code: 0, trashed: names, err: '' })
  })

  it('all of a long list, even when the bin refuses some of it', async () => {
    const files = Array.from({ length: 250 }, (_, i) => file(`f${i}`))
    expect((await rm(files)).trashed).toEqual(files)
    const taken: string[] = []
    const seen = await rm(files, {
      trash: async (paths) => {
        if (paths.includes(files[0]!)) throw new Error('refused')
        taken.push(...paths)
      },
    })
    expect(seen.code).toBe(1)
    expect(taken).toContain(files.at(-1))
  })

  it('a folder without -r is refused', async () => {
    expect(await rm([folder('d')])).toMatchObject({ code: 1, trashed: [], err: expect.stringContaining('Is a directory') })
  })

  it('a missing path is an error, silent under -f, and never stops the rest', async () => {
    const f = file('f')
    expect(await rm([at('gone'), '', f])).toMatchObject({ code: 1, trashed: [f], err: expect.stringContaining("cannot remove ''") })
    expect(await rm(['-f', at('gone'), `${f}/below-a-file`, f])).toMatchObject({ code: 0, trashed: [f], err: '' })
  })

  it('a link goes by itself: dangling, or pointing at a folder', async () => {
    // Junctions on Windows: a symlink needs elevation there, and lstat reports both alike.
    const link = (name: string): string => { fs.symlinkSync(folder(`${name}-target`), at(name), 'junction'); return at(name) }
    const [live, dangling] = [link('live'), link('dangling')]
    fs.rmSync(at('dangling-target'), { recursive: true })
    expect(await rm([live, dangling])).toMatchObject({ code: 0, trashed: [live, dangling], err: '' })
    // GNU would empty the folder behind it.
    expect(await rm(['-r', `${live}/`])).toMatchObject({ code: 0, trashed: [live], err: '' })
  })

  it.skipIf(!IS_WIN32)('/tmp is the folder the shell means by it', async () => {
    const f = file('f')
    const typed = `/tmp/${path.basename(dir)}/f`
    expect(await rm(['-v', typed])).toMatchObject({ code: 0, trashed: [path.join(resolveWindowsTempDir(), path.basename(dir), 'f')], out: [`removed '${typed}'`] })
    expect(fs.existsSync(f)).toBe(true) // the bin is a fake
  })

  // The shell hands `/d/x` over verbatim, and Node would read it as `<current drive>:\d\x`.
  it('MSYS drive paths reach the bin in native form but are printed as typed', async () => {
    const seen = await rm(['-v', '/d/code/a.txt', 'D:/code/b.txt'], { lstat: async () => ({ isDirectory: false }) })
    expect(seen.trashed).toEqual([IS_WIN32 ? 'D:\\code\\a.txt' : '/d/code/a.txt', 'D:/code/b.txt'])
    expect(seen.out).toEqual(["removed '/d/code/a.txt'", "removed 'D:/code/b.txt'"])
  })
})

describe('what is never deleted', () => {
  it('the root, however it is spelled', async () => {
    const link = { stat: async (p: string) => (p === '/rootlink' || p === '/' ? { dev: 1, ino: 1, isDirectory: true } : null) }
    for (const [target, deps] of [['/', {}], ['///', {}], ['/rootlink/', link]] as const) {
      expect(await rm(['-rf', target], deps), target).toMatchObject({ code: 1, trashed: [], err: expect.stringContaining('dangerous') })
    }
    const f = file('f')
    expect(await rm(['--no-preserve-root', f])).toMatchObject({ code: 0, trashed: [f] })
  })

  it('`.` and `..`', async () => {
    const d = folder('d')
    for (const target of [`${d}/.`, `${d}/..`, `${d}/.////`, '/tmp/..', `/tmp/${path.basename(dir)}/..`]) {
      expect(await rm(['-rf', target]), target).toMatchObject({ code: 1, trashed: [], err: expect.stringContaining('refusing') })
    }
  })
})

describe('when the bin refuses', () => {
  const refuse = { trash: async () => { throw new Error('Command failed: windows-trash.exe') } }

  it('reports it and exits 1, -f or not', async () => {
    const f = file('f')
    for (const argv of [[f], ['-f', f]]) {
      expect(await rm(argv, refuse)).toMatchObject({ code: 1, err: expect.stringContaining(`cannot remove '${f}': Command failed`) })
    }
  })

  // windows-trash.exe fails without saying why, so the CLI asks the file system.
  it.skipIf(!IS_WIN32).each([
    ['EBUSY', 'locked'],
    ['EPERM', 'permission denied'],
  ])('says why: %s', async (code, reason) => {
    const [gone, stuck] = [file('gone'), file('stuck')]
    const seen = await rm([gone, stuck], { ...refuse, probeRename: async from => (from === gone ? 'ENOENT' : code) })
    expect(seen.err).toContain(`cannot remove '${stuck}': `)
    expect(seen.err).toContain(reason)
    expect(seen.err).not.toContain(gone) // already in the bin
    expect(seen.code).toBe(1)
  })
})
