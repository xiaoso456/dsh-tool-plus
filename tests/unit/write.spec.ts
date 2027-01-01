/** The write tool on everything a path can name: files, pasted hashline text, archives, databases, conflicts. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { openArchive } from '@oh-my-pi/pi-utils/ar'
import { Database } from 'bun:sqlite'
import { describe, expect, it } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { assertEditableFile } from '../../src/tools/omp/tools/auto-generated-guard.ts'
import { engineSettings } from '../../src/tools/bridge/settings.ts'
import { packArchive } from '../../src/tools/shared/archive/index.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { executeWriteTool } from '../../src/tools/write/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const write = (dir: string, target: string, content: string, config: Config = {}) =>
  executeWriteTool(execFor(dir), resolveConfig(config), { path: target, content })

it('creates a file with its folders and overwrites it later', async () => {
  const dir = tempDir()
  for (const content of ['one\n', 'two\n']) {
    await write(dir, 'deep/er/a.txt', content)
    expect(fs.readFileSync(path.join(dir, 'deep/er/a.txt'), 'utf8')).toBe(content)
  }
})

// The filename pattern must hold for a Windows path too: basename used to split on "/" only.
it('refuses to overwrite a generated file and says what to do instead', async () => {
  const dir = tempDir({ 'zz_generated.go': 'package main\n' })
  await expect(write(dir, 'zz_generated.go', 'x')).rejects.toThrow(/auto-generated[\s\S]*Instead:/i)
  await expect(assertEditableFile(path.join(dir, 'zz_generated.go'), 'some\\dir\\zz_generated.go', engineSettings(resolveConfig({})))).rejects.toThrow()
  expect(fs.readFileSync(path.join(dir, 'zz_generated.go'), 'utf8')).toBe('package main\n')
})

describe('the content is written as given', () => {
  it.each([
    ['LF over a CRLF file', 'a\r\nb\r\n', 'x\ny\n'],
    ['CRLF over an LF file', 'a\nb\n', 'x\r\ny\r\n'],
    ['mixed line endings', 'a\r\nb\r\n', 'x\r\ny\n'],
    ['no BOM over a file with one', '\uFEFFa\n', 'x\n'],
    ['a BOM of its own', 'a\n', '\uFEFF中文\r\n'],
  ])('%s', async (_, original, content) => {
    const dir = tempDir({ 'a.txt': original })
    const { text } = await write(dir, 'a.txt', content)
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe(content)
    expect(text).toBe(`Successfully wrote ${Buffer.byteLength(content)} bytes to a.txt`)
  })

  it('a CRLF file that a program reads, changes and writes back stays CRLF', async () => {
    const dir = tempDir({ 'a.csv': '\uFEFFid,state\r\n1,open\r\n2,open\r\n' })
    const { text } = await executeReadTool(execFor(dir), resolveConfig({}), { path: 'a.csv' }, undefined as never)
    await write(dir, 'a.csv', text.replace('2,open', '2,done'))
    expect(fs.readFileSync(path.join(dir, 'a.csv'), 'utf8')).toBe('\uFEFFid,state\r\n1,open\r\n2,done\r\n')
  })
})

/**
 * Models paste what `read` showed them, headers and line numbers included. Only
 * a full echo is cleaned; anything else is the user's text and stays as it is,
 * and the note appears only when something was removed.
 */
describe('pasted hashline text', () => {
  it.each([
    ['[a.ts#1A2B]\n1:alpha\n2:beta\n', 'alpha\nbeta\n'],
    ['[h#1]\n1:alpha\n', 'alpha\n'],
    ['[a.ts#zzzz]\n1:alpha\n', 'alpha\n'],
    ['plain\nlines\n', 'plain\nlines\n'],
    ['[a.ts]\n1:alpha\n', '[a.ts]\n1:alpha\n'],
    ['[a.ts#1A2B]\n1:alpha\nplain line\n', '[a.ts#1A2B]\n1:alpha\nplain line\n'],
  ])('%j', async (content, expected) => {
    const dir = tempDir()
    const { text } = await write(dir, 'out.txt', content, { editMode: 'hashline' })
    expect(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8')).toBe(expected)
    expect(text.includes('auto-stripped')).toBe(content !== expected)
  })
})

it.each(['zip', 'tar.zst', 'asar'] as const)('adds a member to a %s and keeps the others', async (format) => {
  const dir = tempDir({ [`bundle.${format}`]: await packArchive(format, [['seed.txt', 'seed']]) })
  await write(dir, `bundle.${format}:fresh.txt`, 'fresh\n')
  const reader = await openArchive(path.join(dir, `bundle.${format}`))
  expect(reader.listDirectory('').map(entry => entry.name).sort()).toEqual(['fresh.txt', 'seed.txt'])
  expect(new TextDecoder().decode((await reader.readFile('fresh.txt')).bytes)).toBe('fresh\n')
})

it('inserts, updates and deletes a SQLite row', async () => {
  const dir = tempDir()
  const file = path.join(dir, 'data.sqlite')
  const query = (sql: string): any[] => {
    const db = new Database(file, { create: true })
    try { return db.prepare(sql).all() } finally { db.close() }
  }
  query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)')

  await write(dir, 'data.sqlite:users', '{"name":"inserted"}')
  expect(query('SELECT * FROM users')).toEqual([{ id: 1, name: 'inserted' }])
  await write(dir, 'data.sqlite:users:1', '{"name":"updated"}')
  expect(query('SELECT * FROM users')).toEqual([{ id: 1, name: 'updated' }])
  await write(dir, 'data.sqlite:users:1', '')
  expect(query('SELECT * FROM users')).toEqual([])
})
