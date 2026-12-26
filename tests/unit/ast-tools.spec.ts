/** `ast_grep` and `ast_edit` on real files, and the grammars they download on demand. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { executeAstEditTool } from '../../src/tools/ast-edit/adapter/index.ts'
import { executeAstGrepTool } from '../../src/tools/ast-grep/adapter/index.ts'
import { settleAstEdit } from '../../src/tools/ast-edit/adapter/settle.ts'
import { ensureGrammars, rerunWithGrammars } from '../../src/tools/omp/utils/grammars.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

describe('ast_edit, then applying or discarding it', () => {
  const FILES = { 'src/a.ts': 'foo(1);\nkeep();\n', 'src/sub/b.ts': 'foo(2);\nfoo(3);\n' }
  const preview = (exec: object, ops: object[], paths = ['src']) => executeAstEditTool(exec, resolveConfig({}), { ops, paths })
  const read = (dir: string) => Object.keys(FILES).map(name => fs.readFileSync(path.join(dir, name), 'utf8'))

  const FOO_TO_BAR = [{ pat: 'foo($A)', out: 'bar($A)' }]

  it('shows every match first, and rewrites them once told to', async () => {
    const dir = tempDir(FILES)
    const exec = execFor(dir)
    const { text, applied, replacements } = await preview(exec, FOO_TO_BAR)
    expect(text).toMatch(/NOT modified yet[^]*foo\(1\)[^]*bar\(1\)/)
    expect([applied, replacements, read(dir)]).toEqual([false, 3, Object.values(FILES)])

    expect((await settleAstEdit(exec, 'apply', 'looks right')).text).toContain('Applied 3 replacements in 2 files.')
    expect(read(dir)).toEqual(['bar(1);\nkeep();\n', 'bar(2);\nbar(3);\n'])
    await expect(settleAstEdit(exec, 'apply', 'again')).rejects.toThrow(/No pending action/)
  })

  it('a rejected preview changes nothing, and neither does another conversation resolving it', async () => {
    const dir = tempDir(FILES)
    const exec = execFor(dir)
    await preview(exec, FOO_TO_BAR)
    await expect(settleAstEdit(execFor(dir), 'apply', 'not mine')).rejects.toThrow(/No pending action/)
    expect((await settleAstEdit(exec, 'discard', 'too broad')).text).toBe('Discarded: AST Edit: 3 replacements in 2 files. Reason: too broad')
    await expect(settleAstEdit(exec, 'apply', 'after all')).rejects.toThrow(/No pending action/)
    expect(read(dir)).toEqual(Object.values(FILES))
  })

  it('several previews are settled one by one, the latest first', async () => {
    const dir = tempDir(FILES)
    const exec = execFor(dir)
    await preview(exec, FOO_TO_BAR, ['src/a.ts'])
    await preview(exec, [{ pat: 'keep()', out: 'kept()' }], ['src/a.ts'])
    await settleAstEdit(exec, 'apply', 'the second')
    expect(read(dir)[0]).toBe('foo(1);\nkept();\n')
    await settleAstEdit(exec, 'apply', 'the first')
    expect(read(dir)[0]).toBe('bar(1);\nkept();\n')
  })

  it('says so when the files no longer are what the preview showed', async () => {
    const dir = tempDir(FILES)
    const exec = execFor(dir)
    await preview(exec, FOO_TO_BAR)
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'changed();\n')
    await expect(settleAstEdit(exec, 'apply', 'go')).rejects.toThrow(/Preview is stale[^]*only 2 of 3/)
  })

  it('stages nothing without a match, or without an op', async () => {
    const dir = tempDir(FILES)
    const exec = execFor(dir)
    expect((await preview(exec, [{ pat: 'nope($A)', out: 'x' }])).text).toBe('No replacements made')
    await expect(preview(exec, [])).rejects.toThrow()
    await expect(settleAstEdit(exec, 'apply', 'go')).rejects.toThrow(/No pending action/)
  })
})

describe('ast_grep', () => {
  const run = async (args: object): Promise<string> => {
    const dir = tempDir({ 'sample.h': 'int alpha = 1;\n', 'sample.ts': 'const gamma = 3;\n' })
    return (await executeAstGrepTool(execFor(dir), resolveConfig({}), args)).text
  }

  it('takes the language from the extension', async () => {
    expect(await run({ pat: 'int $NAME = $VAL;', path: 'sample.h' })).toContain('int alpha = 1;')
  })

  it('a listed path that is missing is not split further into paths that exist', async () => {
    const dir = tempDir({ 'src/a.ts': 'one()\n', 'notes/b.ts': 'one()\n', 'c.ts': 'one()\n' })
    const path = 'src/*.ts;notes/ c.ts'
    const { text } = await executeAstGrepTool(execFor(dir), resolveConfig({}), { pat: 'one()', path })
    expect(text).toContain('a.ts')
    expect(text).not.toMatch(/[bc]\.ts/)
  })

  // The same file under another parser: only a `lang` that gets through can break it.
  it('`lang` overrides it, and an unknown one is an error', async () => {
    expect(await run({ pat: 'const $NAME = $VAL', path: 'sample.h', lang: 'typescript' })).toContain('sample.h: parse error')
    await expect(run({ pat: 'x', path: 'sample.h', lang: 'no-such-lang' })).rejects.toThrow(/Unsupported language.*no-such-lang/)
  })
})

it('a search is repeated only after a grammar was installed', async () => {
  expect(await ensureGrammars(['cpp', 'no-such-lang'])).toBe(false) // built in, and unknown: nothing to download
  const first = { missingGrammars: ['no-such-lang'], matches: 7 }
  const search = vi.fn(async () => first)
  expect(await rerunWithGrammars(search)).toBe(first)
  expect(search).toHaveBeenCalledTimes(1)
})
