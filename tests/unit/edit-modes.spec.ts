/**
 * The edit tool as the model meets it: the parameters each mode exposes, how a
 * call finds its mode, and what each mode does to files.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { executeEditTool, registerEdit } from '../../src/tools/edit/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

function definition(editMode: Config['editMode']): any {
  let captured: any
  registerEdit({ tools: { register: (value: any) => { captured = value; return () => {} } } } as never, () => resolveConfig({ editMode }))
  return captured
}

/** Run one call in a fresh directory and return the files it leaves behind. */
async function edit(files: Record<string, string>, args: object, config: Config = {}) {
  const dir = tempDir(files)
  const outcome = await executeEditTool(execFor(dir), resolveConfig(config), args, null)
    .then(result => ({ ...result, error: undefined }), (error: Error) => ({ text: '', diffs: undefined, error: error.message }))
  const after: Record<string, string> = {}
  for (const name of fs.readdirSync(dir, { recursive: true }) as string[]) {
    if (fs.statSync(path.join(dir, name)).isFile()) after[name.replaceAll('\\', '/')] = fs.readFileSync(path.join(dir, name), 'utf8')
  }
  return { ...outcome, files: after }
}

const sloppy = (...lines: string[]): { input: string } => ({ input: lines.join('\n') })

describe('what the model sees', () => {
  it.each([
    ['replace', ['path', 'old_string', 'new_string'], ['replace_all']],
    ['patch', ['path', 'edits'], []],
    ['hashline', ['input'], []],
    ['apply_patch', ['input'], []],
    ['sloppy', ['input'], []],
  ] as const)('%s exposes only its own parameters', (mode, required, optional) => {
    const { parameters, description } = definition(mode)
    expect([...parameters.required].sort()).toEqual([...required].sort())
    expect(Object.keys(parameters.properties).sort()).toEqual([...required, ...optional].sort())
    expect(description).not.toMatch(/\{\{|\{%/)
  })
})

describe('replace', () => {
  it('replaces, deletes with an empty string, and reports the diff', async () => {
    const result = await edit({ 'a.txt': 'hello world\n' }, { path: 'a.txt', old_string: 'hello', new_string: 'bye' })
    expect(result.files).toEqual({ 'a.txt': 'bye world\n' })
    expect(result.diffs).toEqual([{ path: expect.stringContaining('a.txt'), oldText: 'hello world', newText: 'bye world' }])
    expect((await edit({ 'a.txt': 'hello world\n' }, { file_path: 'a.txt', old_string: 'hello ', new_string: '' })).files).toEqual({ 'a.txt': 'world\n' })
  })

  it('a call without new_string is refused instead of deleting', async () => {
    const result = await edit({ 'a.txt': 'hello\n' }, { path: 'a.txt', old_string: 'hello' })
    expect(result).toMatchObject({ error: expect.stringContaining('new_string is required'), files: { 'a.txt': 'hello\n' } })
  })

  it('a wrong folder is corrected when only one file fits', async () => {
    const result = await edit({ 'sub/hello.txt': 'hello\n' }, { path: 'hello.txt', old_string: 'hello', new_string: 'HELLO' })
    expect(result.files).toEqual({ 'sub/hello.txt': 'HELLO\n' })
    expect(result.text).toContain('sub/hello.txt')
  })

  // An explicit 0 was once read as "not set" and replaced by the default.
  it('the fuzzy threshold setting is used as given, 0 included', async () => {
    const args = { path: 'a.txt', old_string: 'alpha\nbeta\nzzz\n', new_string: 'NEW\n' }
    expect((await edit({ 'a.txt': 'alpha\nbeta\ngamma\n' }, args)).error).toMatch(/close enough/i)
    expect((await edit({ 'a.txt': 'alpha\nbeta\ngamma\n' }, args, { editFuzzyThreshold: 0 })).files).toEqual({ 'a.txt': 'NEW\n' })
  })
})

describe('patch', () => {
  it.each([
    ['update', [{ op: 'update', diff: '@@\n alpha\n-beta\n+BETA\n' }], { 'a.txt': 'alpha\nBETA\n' }],
    ['update and move', [{ op: 'update', rename: 'b.txt', diff: '@@\n alpha\n-beta\n+BETA\n' }], { 'b.txt': 'alpha\nBETA\n' }],
    ['delete', [{ op: 'delete' }], {}],
    ['several entries in order', [{ diff: '@@\n-alpha\n+ALPHA\n' }, { diff: '@@\n ALPHA\n-beta\n+BETA\n' }], { 'a.txt': 'ALPHA\nBETA\n' }],
  ])('%s', async (_name, edits, files) => {
    // The shape of `edits` decides, whatever mode is configured.
    for (const editMode of ['patch', 'replace'] as const) {
      expect((await edit({ 'a.txt': 'alpha\nbeta\n' }, { path: 'a.txt', edits }, { editMode })).files).toEqual(files)
    }
  })

  it('creates a file and its folders', async () => {
    expect((await edit({}, { path: 'new/deep.txt', edits: [{ op: 'create', diff: 'hello\n' }] })).files).toEqual({ 'new/deep.txt': 'hello\n' })
  })

  it('an entry that does not match undoes the whole call', async () => {
    const result = await edit({ 'a.txt': 'alpha\nbeta\n' }, { path: 'a.txt', edits: [{ diff: '@@\n-alpha\n+ALPHA' }, { diff: '@@\n-nope\n+X' }] })
    expect(result).toMatchObject({ error: expect.any(String), files: { 'a.txt': 'alpha\nbeta\n' } })
  })

  it('a missing file is an error, not a new file', async () => {
    expect(await edit({}, { path: 'missing.txt', edits: [{ op: 'update', diff: '@@\n-x\n+y\n' }] }))
      .toMatchObject({ error: expect.stringMatching(/file not found/i), files: {} })
  })
})

describe('sloppy and apply_patch', () => {
  it('sloppy edits several files', async () => {
    const result = await edit({ 'a.ts': 'const x = 1\nconst y = 2\n', 'b.ts': 'old\n' }, sloppy(
      '@@:open a.ts', '@@:find', 'const x = 1', '@@:rep', 'const x = 10', '@@:find', 'const y = 2', '@@:after', 'const z = 3',
      '@@:open b.ts', '@@:find', 'old', '@@:rep', 'new',
    ))
    expect(result.files).toEqual({ 'a.ts': 'const x = 10\nconst y = 2\nconst z = 3\n', 'b.ts': 'new\n' })
  })

  it('sloppy lands what matches, names what does not, and fails when nothing does', async () => {
    const miss = ['@@:open b.txt', '@@:find', 'does-not-exist', '@@:rep', 'X']
    const partial = await edit({ 'a.txt': 'alpha\n', 'b.txt': 'beta\n' }, sloppy('@@:open a.txt', '@@:find', 'alpha', '@@:rep', 'ALPHA', ...miss))
    expect(partial.files).toEqual({ 'a.txt': 'ALPHA\n', 'b.txt': 'beta\n' })
    expect(partial.text).toContain('b.txt')
    expect(await edit({ 'b.txt': 'beta\n' }, sloppy(...miss))).toMatchObject({ error: expect.any(String), files: { 'b.txt': 'beta\n' } })
  })

  it('apply_patch adds, updates and deletes in one envelope', async () => {
    const result = await edit({ 'a.txt': 'alpha\n', 'gone.txt': 'x\n' }, {
      input: '*** Begin Patch\n*** Add File: new.txt\n+hello\n*** Update File: a.txt\n@@\n-alpha\n+ALPHA\n*** Delete File: gone.txt\n*** End Patch',
    })
    expect(result.files).toEqual({ 'a.txt': 'ALPHA\n', 'new.txt': 'hello\n' })
  })
})
