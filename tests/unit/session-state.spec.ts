/**
 * State that spans tool calls. Each call builds a fresh `ToolSession`, while the
 * conflict registry and the edit snapshots belong to the conversation and are
 * held by reference (`bridge/session.ts`), so parallel calls share one copy.
 */
import { expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { resolveConfig } from '../../src/config/settings.ts'
import { createOmpSession } from '../../src/tools/bridge/session.ts'
import { executeEditTool } from '../../src/tools/edit/adapter/index.ts'
import { executeGrepTool } from '../../src/tools/grep/adapter/index.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { executeWriteTool } from '../../src/tools/write/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const cfg = resolveConfig({ editMode: 'hashline', writeBackend: 'native' })
const CONFLICTED = 'a\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\nb\n'

it('one state per conversation, and a private one where there is no conversation', () => {
  const [mine, yours] = [execFor(tempDir()), execFor(tempDir())]
  const state = createOmpSession(mine, cfg).state
  expect(createOmpSession(mine, cfg).state).toBe(state)
  expect(createOmpSession(yours, cfg).state).not.toBe(state)
  expect(createOmpSession({}, cfg).state).not.toBe(createOmpSession({}, cfg).state)
})

// read declares itself concurrency safe, so the host really does run these at once.
it('conflicts found by parallel reads get their own numbers, and conflict://N resolves the right file', async () => {
  const dir = tempDir({ 'a.py': CONFLICTED, 'b.py': CONFLICTED })
  const exec = execFor(dir)
  const cfg = resolveConfig({ writeBackend: 'native' })
  const reads = await Promise.all(['a.py', 'b.py'].map(name => executeReadTool(exec, cfg, { path: name }, undefined as never)))
  const ids = reads.map(out => /#(\d+)/.exec(out.text)?.[1])
  expect(new Set(ids).size).toBe(2)

  await executeWriteTool(exec, cfg, { path: `conflict://${ids[0]}`, content: '@theirs' })
  expect(fs.readFileSync(path.join(dir, 'a.py'), 'utf8')).toBe('a\ntheirs\nb\n')
  expect(fs.readFileSync(path.join(dir, 'b.py'), 'utf8')).toBe(CONFLICTED)
})

it('tags from parallel reads both survive, even after the files drift', async () => {
  const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join('')
  const dir = tempDir({ 'a.txt': body, 'b.txt': body })
  const exec = execFor(dir)
  const reads = await Promise.all(['a.txt', 'b.txt'].map(name => executeReadTool(exec, cfg, { path: name }, undefined as never)))
  for (const [i, name] of ['a.txt', 'b.txt'].entries()) {
    const header = /\[[^\]]+#[0-9A-Fa-f]{4}\]/.exec(reads[i]!.text)![0]
    fs.writeFileSync(path.join(dir, name), `inserted\n${body}`)
    await executeEditTool(exec, cfg, { input: `${header}\nPUT 6.=6:\n+edited` }, null)
    expect(fs.readFileSync(path.join(dir, name), 'utf8').split('\n')[6]).toBe('edited')
  }
})

it('edit accepts a tag that grep handed out', async () => {
  const dir = tempDir({ 'sample.ts': 'const alpha = 1\nconst target = 2\n' })
  const exec = execFor(dir)
  const found = await executeGrepTool(exec, cfg, { pattern: 'target', path: dir })
  const tag = /sample\.ts#([0-9A-Fa-f]{4})/.exec(found.text)?.[1]
  await executeEditTool(exec, cfg, { input: `[sample.ts#${tag}]\nPUT 2.=2:\n+const target = 42` }, null)
  expect(fs.readFileSync(path.join(dir, 'sample.ts'), 'utf8')).toBe('const alpha = 1\nconst target = 42\n')
})
