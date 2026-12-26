/** What `grep` and `glob` search, what they leave out, and what they say about it. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { executeGlobTool } from '../../src/tools/glob/adapter/index.ts'
import { executeGrepTool } from '../../src/tools/grep/adapter/index.ts'
import { pluginHost } from '../support/plugin-host.ts'
import { execFor, serve, tempDir } from '../support/tool-fixtures.ts'

const grep = async (dir: string, args: Record<string, unknown>, config: Config = {}) => {
  const { files = [], text } = await executeGrepTool(execFor(dir), resolveConfig(config), { pattern: 'needle', ...args })
  return { files: [...files].sort(), text }
}
const glob = async (dir: string, args: Record<string, unknown>, config: Config = {}) => {
  const { paths = [], text } = await executeGlobTool(execFor(dir), resolveConfig(config), args)
  return { files: [...paths].sort(), text }
}

/** `.gitignore` only counts inside a repository. */
function repository(files: Record<string, string>): string {
  const dir = tempDir(files)
  fs.mkdirSync(path.join(dir, '.git'))
  return dir
}

describe('targets', () => {
  const TREE = {
    'a.ts': 'needle',
    'src/a.ts': 'needle',
    'src/a.test.ts': 'needle',
    'src/deep/b.ts': 'needle',
    'src/gen/c.ts': 'needle',
    'lib/gen/d.ts': 'needle',
    'lib/e.md': 'needle',
  }

  // `*.ts` reaches every folder, `src/*.ts` only src itself: grep once ignored the difference.
  it.each([
    ['*.ts', ['a.ts', 'lib/gen/d.ts', 'src/a.test.ts', 'src/a.ts', 'src/deep/b.ts', 'src/gen/c.ts']],
    ['src/*.ts', ['src/a.test.ts', 'src/a.ts']],
    ['src/**/*.ts', ['src/a.test.ts', 'src/a.ts', 'src/deep/b.ts', 'src/gen/c.ts']],
    ['src/*.ts;lib/*.md', ['lib/e.md', 'src/a.test.ts', 'src/a.ts']],
  ])('%s means the same to both tools', async (target, files) => {
    const dir = tempDir(TREE)
    expect((await grep(dir, { path: target })).files).toEqual(files)
    expect((await glob(dir, { path: target })).files).toEqual(files)
  })

  it.each([
    ['a bare name is excluded at any depth', 'src;lib;!gen', ['lib/e.md', 'src/a.test.ts', 'src/a.ts', 'src/deep/b.ts']],
    ['`**` patterns are too', 'src;!**/*.test.ts', ['src/a.ts', 'src/deep/b.ts', 'src/gen/c.ts']],
    ['a path excludes only that place', 'src;lib;!src/gen', ['lib/e.md', 'lib/gen/d.ts', 'src/a.test.ts', 'src/a.ts', 'src/deep/b.ts']],
    ['only exclusions search the workspace', '!src', ['a.ts', 'lib/e.md', 'lib/gen/d.ts']],
  ])('%s', async (_name, target, files) => {
    const dir = tempDir(TREE)
    expect((await grep(dir, { path: target })).files).toEqual(files)
    // glob lists folders as well.
    expect((await glob(dir, { path: target })).files.filter(file => !file.endsWith('/'))).toEqual(files)
  })

  it('an excluded path does not reach a folder of the same name further down', async () => {
    const dir = tempDir({ 'src/gen/a.ts': 'needle', 'src/deep/src/gen/b.ts': 'needle', 'src/deep/gen/c.ts': 'needle' })
    const files = ['src/deep/gen/c.ts', 'src/deep/src/gen/b.ts']
    expect((await grep(dir, { path: 'src;!src/gen' })).files).toEqual(files)
    expect((await glob(dir, { path: 'src/**/*.ts;!src/gen' })).files).toEqual(files)
  })

  // Models know the glob as `pattern`; dropped unread, the whole tree came back.
  it.each([
    ['alone', { pattern: '*.md' }, ['lib/e.md']],
    ['beside a folder', { path: 'src', pattern: '*.test.ts' }, ['src/a.test.ts']],
    ['several of each', { path: 'src/;lib', pattern: 'a.ts;*.md' }, ['lib/e.md', 'src/a.ts']],
    ['with exclusions in both', { path: 'src;!**/*.test.ts', pattern: '**/*.ts;!deep/b.ts' }, ['src/a.ts', 'src/gen/c.ts']],
    ['that only excludes', { path: 'lib', pattern: '!gen' }, ['lib/e.md']],
  ])('glob: `pattern` %s', async (_name, args, files) => {
    expect((await glob(tempDir(TREE), args)).files).toEqual(files)
  })

  it('glob refuses an argument it does not have', async () => {
    await expect(glob(tempDir(TREE), { glob: '*.md' })).rejects.toThrow('`glob`')
  })

  it('a file whose name really starts with `!` is a file', async () => {
    const dir = tempDir({ '!notes.txt': 'needle', 'other.txt': 'needle' })
    expect((await grep(dir, { path: '!notes.txt' })).files).toEqual(['!notes.txt'])
    expect((await glob(dir, { path: '!notes.txt' })).files).toEqual(['!notes.txt'])
  })

  it('a missing path is an error that says where it looked', async () => {
    const dir = tempDir()
    await expect(grep(dir, { path: 'missing-a; missing-b' })).rejects.toThrow(
      `Path not found: missing-a\nworking directory: ${dir}\n\nPath not found: missing-b\nworking directory: ${dir}`,
    )
    await expect(glob(dir, { path: 'missing-dir/**/*.ts' })).rejects.toThrow(`Path not found: missing-dir\nworking directory: ${dir}`)
  })
})

describe('settings fill in what a call leaves out, and a call wins', () => {
  const files = () => repository({ '.gitignore': 'secret.txt\n', 'secret.txt': 'needle', 'open.txt': 'NEEDLE needle' })

  it('gitignore', async () => {
    for (const [tool, key, args] of [[grep, 'grepGitignoreDefault', {}], [glob, 'globGitignoreDefault', { path: '*.txt' }]] as const) {
      expect((await tool(files(), args)).files).toEqual(['open.txt'])
      expect((await tool(files(), args, { [key]: false })).files).toEqual(['open.txt', 'secret.txt'])
      expect((await tool(files(), { ...args, gitignore: true }, { [key]: false })).files).toEqual(['open.txt'])
    }
  })

  it('letter case', async () => {
    const dir = tempDir({ 'a.txt': 'Foo' })
    expect((await grep(dir, { pattern: 'foo' })).files).toEqual([])
    expect((await grep(dir, { pattern: 'foo' }, { grepCaseDefault: false })).files).toEqual(['a.txt'])
    expect((await grep(dir, { pattern: 'foo', case: true }, { grepCaseDefault: false })).files).toEqual([])
  })

  it('hidden files', async () => {
    const dir = tempDir({ '.dot.txt': 'x', 'plain.txt': 'x' })
    expect((await glob(dir, { path: '*' }, { globHiddenDefault: false })).files).toEqual(['plain.txt'])
    expect((await glob(dir, { path: '*', hidden: true }, { globHiddenDefault: false })).files).toEqual(['.dot.txt', 'plain.txt'])
  })
})

describe('grep patterns and files', () => {
  it('falls back to PCRE2 for what Rust regex cannot do', async () => {
    const dir = tempDir({ 'x.txt': 'foobar\n' })
    expect((await grep(dir, { pattern: '(?<=foo)bar' })).files).toEqual(['x.txt'])
    expect((await grep(dir, { pattern: '(?<!foo)bar' })).files).toEqual([])
  })

  it('searches a large file to its end', async () => {
    const dir = tempDir({ 'big.txt': `${'x'.repeat(100)}\n`.repeat(47_000) + 'needle\n' })
    const { files, text } = await grep(dir, { path: 'big.txt' })
    expect(files).toEqual(['big.txt'])
    expect(text).not.toContain('Searched only the first')
  })
})

describe('nothing is left out silently', () => {
  it.each([
    ['a folder', 'src', 'a.ts'],
    ['several folders', 'src;lib', 'a.ts'],
    ['a line range', 'src/a.ts:1-2', 'a.ts'],
    ['a folder without a match', 'lib', undefined],
  ])('grep says that a broken regex was searched as text, in %s', async (_name, target, found) => {
    const dir = tempDir({ 'src/a.ts': 'needle|++x\n', 'lib/b.ts': 'hay\n' })
    const { files, text } = await grep(dir, { pattern: 'needle|++x', path: target })
    expect(files.map(file => path.basename(file))).toEqual(found ? [found] : [])
    expect(text).toMatch(/\[Invalid regex \([^]*\); searched as literal text\]/)
  })

  it('grep names a gitignored file that would have matched, unless it is excluded too', async () => {
    const dir = repository({ '.gitignore': 'dist\n', 'dist/out.js': 'needle', 'a.ts': 'hay' })
    expect((await grep(dir, {})).text).toMatch(/No matches found\nGitignored files match \(e\.g\. dist\/out\.js\)/)
    expect((await grep(dir, { path: '!dist' })).text).not.toContain('Gitignored')
  })

  it('grep names binary files whose content matches', async () => {
    const dir = tempDir({ 'blob.bin': Buffer.from('\0\0needle\0') })
    expect((await grep(dir, {})).text).toMatch(/No matches in text files\nBinary files also match .*blob\.bin/)
  })

  it('grep says when it cut long lines', async () => {
    expect((await grep(tempDir({ 'a.txt': `needle ${'A'.repeat(2000)}` }), {})).text).toMatch(/lines truncated to \d+ chars/)
  })

  // [settings, limit asked for, files returned, clamp mentioned]
  it.each([
    [{ globLimitDefault: 3 }, undefined, 3, false],
    [{ globLimitDefault: 8, globLimitMax: 4 }, undefined, 4, false],
    [{ globLimitMax: 4 }, 9, 4, true],
    [{ globLimitMax: 10 }, 10, 10, false],
  ] satisfies [Config, number | undefined, number, boolean][])('glob limit %j, asked %s', async (config, limit, count, clamped) => {
    const dir = tempDir(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.txt`, 'x'])))
    const { files, text } = await glob(dir, { path: '*', limit }, config)
    expect(files).toHaveLength(count)
    expect(text).toContain('limit reached')
    expect(text.includes(`Requested limit ${limit} clamped to the max of ${count}`)).toBe(clamped)
  })
})

it('searches sent in one step run side by side, also over the same page', async () => {
  // The page is held back until both greps ask for it: had any of the four to wait for the one before, the second never would.
  const waiting: Array<() => void> = []
  const origin = await serve((_req, res) => {
    waiting.push(() => res.writeHead(200, { 'content-type': 'text/plain' }).end('needle in the page\n'))
    if (waiting.length === 2) for (const answer of waiting) answer()
  })
  const { callTogether } = (await pluginHost({ astGrepEnabled: true })).conversation(tempDir({ 'needle.ts': 'find(1)\n' }))
  const page = { pattern: 'needle', path: `${origin}/page.txt` }
  const results = await callTogether(['grep', page], ['glob', { path: '*.ts' }], ['ast_grep', { pat: 'find($A)', path: '.' }], ['grep', page])
  expect(results.map(({ text }) => text)).toEqual(
    ['needle in the page', 'needle.ts', 'find(1)', 'needle in the page'].map(found => expect.stringContaining(found)))
}, 10_000)
