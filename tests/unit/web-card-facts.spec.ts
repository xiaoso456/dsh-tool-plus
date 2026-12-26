/**
 * What a card head says, and how the card data behind it is kept within bounds:
 * the pure functions under the rows that web-cards.spec.ts renders.
 */
import { describe, expect, it } from 'vitest'
import { displayPath, openablePath } from '../../src/web/client/card-paths.ts'
import { cardState, callIntent, firstLine, lineCount, parseShellStatus } from '../../src/web/client/row-utils.ts'
import { astEditRuleLine } from '../../src/web/client/rows/command-card-facts.ts'
import { fallbackCardLink, fallbackCardSummary } from '../../src/web/client/rows/fallback-card-facts.ts'
import { imageCardMaterial, imageFitBox } from '../../src/web/client/rows/image-card.ts'
import { searchCardFacts } from '../../src/web/client/rows/search-card-facts.ts'
import * as contract from '../../src/web/contract.ts'
import { projectAstEditCardMeta } from '../../src/web/host/ast-edit.ts'
import { parseNumberedDiffHunks, projectEditCardMeta } from '../../src/web/host/edit.ts'
import { readCardMeta } from '../../src/web/host/read.ts'
import { searchMatchesCardMeta, searchPathsCardMeta } from '../../src/web/host/search.ts'

const t = ((key: string, params: object = {}) => [key, ...Object.values(params)].join(' ')) as never

describe('the fact a head states', () => {
  it.each<[string, Record<string, unknown> | null, string]>([
    ['read', { path: 'D:/ws/src/a.ts:1-2' }, 'src/a.ts:1-2'],
    ['read', { file_path: 'D:/ws/src/a.ts' }, 'src/a.ts'],
    ['bash', { command: 'ls', description: '列目录' }, 'ls'],
    ['ast_edit', { paths: ['D:/ws/src/a.ts'] }, 'src/a.ts'],
    ['grep', { path: 'src', pattern: 'alpha\nbeta' }, 'alpha'],
    // A search term is not a path, whatever it looks like.
    ['grep', { pattern: '/d/users' }, '/d/users'],
    ['grep', { pattern: 'D:/ws/src' }, 'D:/ws/src'],
    ['ast_grep', { pat: '\\\\d+\\\\w' }, '\\\\d+\\\\w'],
    ['glob', { path: 'D:/ws/src/*.ts; /d/ws/e2e/*.ts' }, 'src/*.ts; e2e/*.ts'],
    // The engine reads file_path first; naming the other one would be a lie.
    ['edit', { path: 'D:/ws/wrong.ts', file_path: 'D:/ws/real.ts' }, 'real.ts'],
    ['edit', { input: '*** Begin Patch\n*** Update File: D:/ws/a.ts\n@@\n-1\n+2\n*** End Patch' }, 'a.ts'],
    ['edit', { input: '@@:open D:/ws/a.ts\n@@:find\n1' }, 'a.ts'],
    ['edit', { input: '@@:open "D:/ws/my dir/a.ts"\n@@:find\n1' }, 'my dir/a.ts'],
    ['edit', { input: '@@:open "D:/ws/a.ts\n@@:find\n1' }, '"D:/ws/a.ts'],
    ['edit', { input: '[D:/ws/a.ts#1A2B]\nPUT 1-1:\n+x' }, 'a.ts'],
    // Nothing recognisable: any text, then the argument count.
    ['write', { content: 'line one\nline two' }, 'line one'],
    ['glob', { hidden: true }, 'generic.params 1'],
    ['mystery', null, 'generic.noDetail'],
  ])('%s %j', (tool, args, fact) => {
    expect(fallbackCardSummary(tool, args, 'D:/ws', t)).toBe(fact)
  })

  it.each<[string, Record<string, unknown>, string | null]>([
    ['read', { path: 'D:/ws/a.ts:1-2' }, 'D:/ws/a.ts'],
    ['read', { path: 'D:/ws/a.zip:inner/x.txt' }, 'D:/ws/a.zip'],
    ['edit', { input: '[D:/ws/a.ts#1A2B]\nPUT 1-1:\n+x' }, 'D:/ws/a.ts'],
    // Bracketed file content is not a second file.
    ['edit', { input: '@@:open "D:/ws/my a.toml"\n@@:find\n[package]\n@@:rep\n[lib]' }, 'D:/ws/my a.toml'],
    ['edit', { input: '*** Begin Patch\n*** Update File: a.toml\n@@\n [package]\n-x\n+y\n*** End Patch' }, 'a.toml'],
    ['read', { path: 'https://example.com/a' }, null],
    ['grep', { path: 'D:/ws/src', pattern: 'x' }, null],
  ])('%s %j links to %s', (tool, args, link) => {
    expect(fallbackCardLink(tool, args)).toBe(link)
  })

  it.each([
    [{ path: '/w/app/a.ts; /w/app/src' }, ['search.scope a.ts; src', 'search.matches 1 1 1']],
    [{ path: '/home/me/notes' }, ['search.scope ~/notes', 'search.matches 1 1 1']],
    // The end of a long path says which directory it was.
    [{ path: '/w/app/packages/something/deeply/nested/fixtures' }, ['search.scope …/deeply/nested/fixtures', 'search.matches 1 1 1']],
    [{}, ['search.matches 1 1 1']],
  ])('a search scope %j', (args, facts) => {
    const meta = { kind: 'search', shape: 'matches', files: [{ path: 'a', matches: [{ lineNumber: 1, line: 'x' }] }], truncated: false, total: 1 } as const
    expect(searchCardFacts(args, meta as never, '/w/app', t, '/home/me')).toEqual(facts)
  })

  it('an ast_edit rule, and how many more there were', () => {
    expect(astEditRuleLine({ ops: [{ pat: 'a', out: '' }, { pat: 'b', out: 'c' }] }, t)).toBe('astEdit.rules: a → · astEdit.rulesRest 1')
    expect(astEditRuleLine({ ops: 'run' }, t)).toBeNull()
  })

  it('small text rules', () => {
    expect(callIntent({ description: '  \n' })).toBe('')
    expect(firstLine(`\n${'x'.repeat(500)}\nrest`)).toHaveLength(200)
    expect(['', 'a', 'a\n', 'a\nb'].map(lineCount)).toEqual([0, 1, 1, 2])
  })
})

describe('paths', () => {
  it.each([
    ['D:\\w\\app\\src\\a.ts', 'src/a.ts'],
    ['d:/w/app/src/a.ts', 'src/a.ts'],
    ['C:\\Users\\me\\pic.png', '~/pic.png'],
    ['E:\\other\\a.ts', 'E:/other/a.ts'],
    ['D:\\w\\apple\\a.ts', 'D:/w/apple/a.ts'],
    ['/d/w/app/src/a.ts:1-9', 'src/a.ts:1-9'],
    ['/D/w/app', 'D:/w/app'],
    ['/mnt/e/other/a.ts', 'E:/other/a.ts'],
    ['/data/a.ts', '/data/a.ts'],
    ['src/a.ts', 'src/a.ts'],
  ])('%s is shown as %s', (path, shown) => {
    expect(displayPath(path, 'D:\\w\\app', 'C:\\Users\\me')).toBe(shown)
  })

  // Without a workspace root the platform is unknown, so nothing is guessed.
  it.each(['', '/', '/d/a.ts', '//server/a', 'D:', '/tmp/a.ts'])('%j is shown as given when the workspace is unknown', path => {
    expect(displayPath(path, undefined)).toBe(path)
  })

  it('a backslash in a POSIX name stays one', () => {
    expect(displayPath('/w/app/a\\b', '/w/app', '/home/me')).toBe('a\\b')
  })

  it.each([
    ['src/a.ts', 'D:\\w', 'src/a.ts'], ['C:/a.ts', 'D:\\w', 'C:/a.ts'], ['/tmp/a.ts', '/w', '/tmp/a.ts'], ['/c/a.ts', '/w', '/c/a.ts'],
    ['/c/a.ts', 'D:\\w', 'C:/a.ts'], ['/mnt/c/a.ts', 'D:\\w', 'C:/a.ts'],
    ['~/a.ts', '/w', null], ['/tmp/a.ts', 'D:\\w', null], ['https://x/a', 'D:\\w', null],
  ])('%s in %s is opened as %s', (path, cwd, opened) => {
    expect(openablePath(path, cwd)).toBe(opened)
  })
})

describe('the outcome of a call', () => {
  it.each([
    ['out\n[exit code: 2]', { output: 'out', exitCode: 2 }],
    ['out\n[exit code: null]', { output: 'out', exitCode: null }],
    ['out\n[timed out after 30000ms]\n[killed by signal: SIGKILL]', { output: 'out', timedOut: true, signal: 'SIGKILL' }],
    ['[exit code: 2]\nout', { output: '[exit code: 2]\nout', exitCode: undefined }],
  ])('%j', (text, expected) => {
    expect(parseShellStatus(text)).toMatchObject(expected)
  })

  it('a non-zero exit is a result, not a failed call', () => {
    const meta = { kind: 'terminal', mode: 'foreground', exitCode: 2, timedOut: false, aborted: false }
    expect(cardState({ kind: 'tool-result', isError: false, meta })).toBe('ok')
  })
})

describe('image cards', () => {
  it.each([
    [32, 32, 32, 32, 'center'],
    [1000, 1000, 240, 240, 'center'],
    [1200, 200, 240, 60, 'left center'],
    [200, 1200, 60, 240, 'center top'],
  ])('%sx%s is drawn at %sx%s, cropped from the %s', (width, height, boxWidth, boxHeight, objectPosition) => {
    expect(imageFitBox({ width, height })).toEqual({ width: boxWidth, height: boxHeight, objectPosition })
  })

  it('needs a usable reference and nothing it would have to hide', () => {
    const attachment = { attachmentId: 'sha256:1', mediaType: 'image/png', bytes: 9, width: 64, height: 64 }
    const material = (content: unknown[]) => imageCardMaterial({ kind: 'tool-result', call: { argsRaw: '{"path":"a.png"}' }, content, isError: false }, '/w')
    expect(material([{ type: 'image', attachment }])?.images).toEqual([attachment])
    expect(material([{ type: 'image', attachment: { ...attachment, width: 0 } }])).toBeNull()
    expect(material([{ type: 'image', attachment }, { type: 'file' }])).toBeNull()
  })
})

describe('edit diffs', () => {
  it('drops the line numbers and starts a new hunk where they jump', () => {
    expect(parseNumberedDiffHunks(' 1|a\n-2|b\n+2|B\n 3|c\n 9|x\n-10|y\n+10|10|Y')).toEqual([
      { oldLines: ['a', 'b', 'c'], newLines: ['a', 'B', 'c'] },
      { oldLines: ['x', 'y'], newLines: ['x', '10|Y'] },
    ])
    expect(parseNumberedDiffHunks(' 1|only\n 2|context')).toEqual([])
  })

  it('draws a new or moved file as an addition, and has no card without a change', () => {
    const project = (diff: string, moved = false) => projectEditCardMeta([{ path: 'a.ts', diff, moved }])
    expect(project('+1|x')?.diffs).toEqual([{ path: 'a.ts', oldText: null, newText: 'x' }])
    expect(project('-1|x\n+1|y', true)?.diffs[0]!.oldText).toBeNull()
    expect(project('')).toBeNull()
  })
})

// Card data travels in the session record, so every projection is capped, and the browser half checks it again.
describe('size limits', () => {
  const many = (count: number, make: (i: number) => unknown): any[] => Array.from({ length: count }, (_, i) => make(i))
  const wide = 'x'.repeat(200)

  it.each<[string, unknown, number, (meta: unknown) => unknown]>([
    ['read', readCardMeta({}, { path: '/a.ts', display: { text: many(3_000, () => wide).join('\n'), startLine: 1 }, totalLines: 3_000 }), contract.READ_META_MAX_BYTES, contract.narrowReadCardMeta],
    ['grep', searchMatchesCardMeta({ displayContent: many(500, i => `# ${i}-${wide}.ts\n*1│hit`).join('\n\n'), cwd: '/w', matchCount: 500 }), contract.SEARCH_META_MAX_BYTES, contract.narrowSearchCardMeta],
    ['glob', searchPathsCardMeta({ paths: many(1_000, i => `${wide}-${i}`), total: 1_000 }), contract.SEARCH_META_MAX_BYTES, contract.narrowSearchCardMeta],
    ['ast_edit', projectAstEditCardMeta({ displayContent: '中"\n'.repeat(60_000), fileReplacements: [{ path: 'a.ts', count: 5 }], totalReplacements: 5, applied: true }), contract.AST_EDIT_META_MAX_BYTES, contract.narrowAstEditCardMeta],
    ['edit', projectEditCardMeta(many(4, i => ({ path: `${i}.ts`, diff: many(250, n => `+${n + 1}|${wide}`).join('\n'), moved: false }))), contract.EDIT_META_MAX_BYTES, contract.narrowEditCardMeta],
  ])('%s fills its budget without exceeding it', (_tool, meta, budget, narrow) => {
    const bytes = Buffer.byteLength(JSON.stringify(meta))
    expect(bytes).toBeLessThanOrEqual(budget)
    expect(bytes).toBeGreaterThan(budget * 0.7)
    expect(narrow(meta)).toEqual(meta)
  })

  // Cards are built on the host's main thread: everything waits for them. This took 17 seconds.
  it('thousands of changes do not hold up the host', () => {
    const diff = many(4_000, i => `-${i * 9 + 1}|${wide}\n+${i * 9 + 1}|${wide}`).join('\n...\n')
    const start = performance.now()
    const { diffs } = projectEditCardMeta([{ path: 'a.ts', diff, moved: false }])!
    expect(performance.now() - start).toBeLessThan(1_000)
    expect(diffs.length).toBeGreaterThan(200)
  })

  it('cutting text never splits a character', () => {
    for (let cap = 0; cap <= 8; cap++) expect(contract.capText('😀😀', cap)).toBe('😀'.repeat(Math.floor(cap / 4)))
  })

  it('data of the wrong shape, from another version for instance, is no card rather than a crash', () => {
    const narrowers = Object.entries(contract).filter(([name]) => name.startsWith('narrow'))
    expect(narrowers.length).toBeGreaterThan(5)
    const read = { kind: 'read', path: 'a', offset: 1, lines: [{ number: 1, text: 'a' }], totalLines: 1 }
    for (const [name, narrow] of narrowers) {
      for (const value of [undefined, null, 1, 'write', [], {}, ...['write', 'edit', 'ast_edit', 'read', 'search', 'terminal'].map(kind => ({ kind }))]) {
        expect((narrow as (value: unknown) => unknown)(value), name).toBeNull()
      }
    }
    expect(contract.narrowReadCardMeta({ ...read, lines: [{ number: 2, text: 'past the end' }] })).toBeNull()
    expect(contract.narrowReadCardMeta({ ...read, lines: [{ number: 1, text: 'x'.repeat(contract.READ_META_MAX_BYTES) }] })).toBeNull()
  })
})
