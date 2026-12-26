/** `read` on a SQLite database: tables, rows and queries as text, and queries that take too long. */
import { describe, expect, it } from 'vitest'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { resolveConfig } from '../../src/config/settings.ts'
import { executeReadTool, renderReadOutput } from '../../src/tools/read/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const dir = tempDir()
const db = new DatabaseSync(path.join(dir, 'app.db'))
db.exec(`
  CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, photo BLOB, twice INT GENERATED ALWAYS AS (id * 2) VIRTUAL);
  CREATE TABLE big (id INTEGER PRIMARY KEY, stamp INTEGER, formula TEXT);
  INSERT INTO big VALUES (9223372036854775807, 9007199254740993, '1+2'), (1, -9223372036854775808, '1 2');
  CREATE TABLE pair (a INT, b INT, PRIMARY KEY (a, b));
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30)
    INSERT INTO users (name, photo) SELECT 'user ' || i, zeroblob(2048) FROM n;
`)
db.close()

async function read(selector: string, signal?: AbortSignal): Promise<string> {
  const target = { path: `app.db${selector}` }
  return renderReadOutput(await executeReadTool(execFor(dir, signal), resolveConfig({}), target, undefined as never))
}

const sql = (query: string): string => `?q=${encodeURIComponent(query)}`
const ENDLESS = sql('WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n')

describe('selectors', () => {
  it.each([
    ['', ['big (2 rows)', 'pair (0 rows)', 'users (30 rows)']],
    [':users', ['CREATE TABLE users', '| user 5 |', '[25 more rows; append :users?limit=20&offset=5']],
    [':users:7', ['id: 7', 'name: user 7', 'photo: <BLOB 2.0KB>', 'twice: 14']],
    [':users:99', ["No row found in table 'users' for key '99'"]],
    [':big', ['9007199254740993', '-9223372036854775808']],
    [':big:9223372036854775807', ['id: 9223372036854775807', 'stamp: 9007199254740993']],
    [sql('SELECT max(stamp) AS m, 1.5 AS r FROM big'), ['| 9007199254740993 | 1.5 |']],
    ['?q=SELECT 1+2 AS three', ['| 3     |']],
    [":big?where=formula='1+2'", ['1+2', '9223372036854775807']],
    [sql('SELECT name AS n FROM users WHERE id = 3'), ['| n      |', '| user 3 |']],
    [sql('SELECT a.id FROM users a, users b, users c'), ['[Output capped at 1000 rows']],
  ])('`app.db%s`', async (selector, expected) => {
    const text = await read(selector)
    for (const part of expected) expect(text).toContain(part)
  })

  it('the next page keeps the filter and the order', async () => {
    const first = await read(':users?where=id>5+5&order=id:desc&limit=15')
    expect(first.match(/user \d+/g)?.[0]).toBe('user 30')
    const next = /append (\S+) to/.exec(first)![1]!
    const second = await read(next)
    expect(second.match(/user \d+/g)).toEqual(['user 15', 'user 14', 'user 13', 'user 12', 'user 11'])
    expect(second).not.toContain('more rows')
  })

  it.each([
    [':nope', "table 'nope' not found"],
    [':pair:1', 'composite primary key'],
    [':users?where=1;DROP TABLE users', 'must not contain comments or statement terminators'],
    [sql('DELETE FROM users'), 'readonly'],
  ])('refuses `%s`', async (selector, reason) => {
    await expect(read(selector)).rejects.toThrow(reason)
  })
})

it('a query that never ends leaves the host free, and stops when cancelled', async () => {
  const cancel = new AbortController()
  let beats = 0
  const beat = setInterval(() => { if (++beats === 10) cancel.abort() }, 20)
  await expect(read(ENDLESS, cancel.signal)).rejects.toThrow('aborted')
  clearInterval(beat)
  expect(beats).toBeGreaterThanOrEqual(10)
})
