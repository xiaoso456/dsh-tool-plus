import { describe, expect, it } from 'vitest'
import { crumbsOf, dirOfPath, firstMatchIndex, parentOfPath } from '../../src/client/path-text.ts'

it.each([
  ['D:\\tools\\zip.exe', 'D:/tools'],
  ['D:/tools/', 'D:/tools/'],
  // No extension: a folder somebody typed without its slash.
  ['D:/Program Files/Git', 'D:/Program Files/Git/'],
  // A bare drive letter would be read as a relative path.
  ['D:\\zip.exe', 'D:/'],
  ['zip.exe', undefined],
  ['  ', undefined],
])('browsing from %j starts in %j', (typed, folder) => {
  expect(dirOfPath(typed)).toBe(folder)
})

it.each([
  ['D:/tools/bin', ['D:/', 'D:/tools', 'D:/tools/bin']],
  ['/usr/local', ['/usr', '/usr/local']],
  ['', []],
])('%j breaks into usable steps', (path, steps) => {
  expect(crumbsOf(path).map(crumb => crumb.path)).toEqual(steps)
})

it.each([
  ['D:/tools/bin/', 'D:/tools'],
  ['D:/tools', 'D:/'],
  ['D:/', null],
  ['/usr', '/'],
  ['/', null],
])('up from %j is %j', (path, parent) => {
  expect(parentOfPath(path)).toBe(parent)
})

describe('typing to jump', () => {
  const names = ['alpha.exe', 'Zip.exe', 'zstd.exe', 'Zulu.exe']

  it.each([
    ['z', -1, 1],
    ['zs', -1, 2],
    ['z', 1, 2],
    ['z', 3, 1],
    ['q', -1, -1],
    ['', -1, -1],
  ])('%j from row %i goes to row %i', (typed, from, row) => {
    expect(firstMatchIndex(names, typed, from)).toBe(row)
  })
})
