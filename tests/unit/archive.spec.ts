/**
 * Archives under Node. The decoders in `@oh-my-pi/pi-utils/ar` are written for
 * Bun (files, crc32, sha256), so a gap in our Bun shim shows up in one exotic
 * container only; hence one real fixture per container family, and a round trip
 * for every format we write.
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { type ArchiveFormat, openArchive, sniffArchiveFormat } from '@oh-my-pi/pi-utils/ar'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { executeGrepTool } from '../../src/tools/grep/adapter/index.ts'
import { packArchive, readArchiveEntries, unzip, unzipText } from '../../src/tools/shared/archive/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const fixture = (name: string): Uint8Array => new Uint8Array(fs.readFileSync(new URL(`../fixtures/archive/${name}`, import.meta.url)))
const names = (reader: { listDirectory(dir: string): { name: string }[] }): string[] => reader.listDirectory('').map(entry => entry.name)

describe('reading', () => {
  it.each([
    ['asar-valid.asar', 'asar', ['docs', 'empty.bin']],
    ['rar4-default.rar', 'rar', ['input']],
    ['rar5-default.rar', 'rar', ['input']],
    ['sevenzip-default.7z', '7z', ['empty.txt', 'nested']],
    ['cab-mszip.cab', 'cab', ['nested', 'root.txt']],
    ['cpio-newc.cpio', 'cpio', ['dir', 'hard.txt', 'root.txt']],
    ['lzh-level2-lh7.lzh', 'lzh', ['hello.txt', 'nested']],
    ['arj-method1.arj', 'arj', ['hello.txt', 'nested']],
    ['minimal-gzip.rpm', 'rpm', ['dir', 'hard.txt', 'root.txt']],
    ['tiny.deb', 'deb', ['control', 'debian-binary', 'usr']],
    ['unix-gnu.a', 'ar', ['nested', 'short.txt']],
    ['zip-zip64.zip', 'zip', ['zip64.txt']],
    ['zip-zstd.zip', 'zip', ['nested']],
  ] satisfies [string, ArchiveFormat, string[]][])('%s', async (name, format, topLevel) => {
    const bytes = fixture(name)
    expect(sniffArchiveFormat(bytes)).toBe(format)
    expect(names(await openArchive({ bytes, format }))).toEqual(topLevel)
  })

  it('refuses encrypted members and hides paths that escape the archive', async () => {
    await expect(openArchive({ bytes: fixture('zip-encrypted.zip'), format: 'zip' })).rejects.toThrow(/Encrypted/)
    expect(names(await openArchive({ bytes: fixture('zip-traversal.zip'), format: 'zip' }))).toEqual([])
  })
})

describe('writing', () => {
  it.each(['zip', 'tar', 'tar.gz', 'tar.zst', 'asar'] satisfies ArchiveFormat[])('%s round trip', async (format) => {
    const file = path.join(tempDir(), `bundle.${format}`)
    fs.writeFileSync(file, await packArchive(format, [['inner.txt', 'member\n'], ['nested/deep.txt', 'nested\n']]))
    const members = await readArchiveEntries(file, format)
    expect([...members].map(([name, bytes]) => [name, new TextDecoder().decode(bytes as Uint8Array)]).sort())
      .toEqual([['inner.txt', 'member\n'], ['nested/deep.txt', 'nested\n']])
    expect((await openArchive(file)).format).toBe(format)
  })

  it('refuses a format it can only read', async () => {
    await expect(packArchive('rar', [['a.txt', 'a']])).rejects.toThrow(/read-only/)
  })
})

it('documents built on ZIP are looked up by member path', async () => {
  const entries = await unzip(fixture('zip-zip64.zip'))
  expect(unzipText(entries, 'zip64.txt')).toBeTruthy()
  expect(unzipText(entries, 'nope.txt')).toBeUndefined()
})

it('grep honours a line range inside an archive member', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `line-${i + 1}`).join('\n')
  const dir = tempDir({ 'demo.zip': await packArchive('zip', [['data/numbers.txt', lines]]) })
  const { text } = await executeGrepTool(execFor(dir), resolveConfig({}), { pattern: 'line-2', path: 'demo.zip:data/numbers.txt:22-24' })
  expect([...text.matchAll(/^\*(\d+)/gm)].map(match => match[1])).toEqual(['22', '23', '24'])
})
