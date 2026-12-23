/** `ast_grep` and `ast_edit` on real files, and the grammars they download on demand. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { executeAstEditTool } from '../../src/tools/ast-edit/adapter/index.ts'
import { executeAstGrepTool } from '../../src/tools/ast-grep/adapter/index.ts'
import { ensureGrammars, rerunWithGrammars } from '../../src/tools/omp/utils/grammars.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

describe('ast_edit', () => {
  const FILES = { 'src/a.ts': 'foo(1);\nkeep();\n', 'src/sub/b.ts': 'foo(2);\nfoo(3);\n' }
  const run = (dir: string, ops: object[]) => executeAstEditTool(execFor(dir), resolveConfig({}), { ops, paths: ['src'] }, null)
  const read = (dir: string) => Object.keys(FILES).map(name => fs.readFileSync(path.join(dir, name), 'utf8'))

  it('rewrites every match in one call', async () => {
    const dir = tempDir(FILES)
    expect(await run(dir, [{ pat: 'foo($A)', out: 'bar($A)' }])).toMatchObject({ applied: true, replacements: 3 })
    expect(read(dir)).toEqual(['bar(1);\nkeep();\n', 'bar(2);\nbar(3);\n'])
  })

  it('changes nothing without a match, or without an op', async () => {
    const dir = tempDir(FILES)
    expect((await run(dir, [{ pat: 'nope($A)', out: 'x' }])).applied).not.toBe(true)
    await expect(run(dir, [])).rejects.toThrow()
    expect(read(dir)).toEqual(Object.values(FILES))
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
