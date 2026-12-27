/**
 * Tool cards from end to end: run the real tool, project its card metadata as
 * the host would, and render the real row. The host's own UI primitives are the
 * only stand-ins.
 */
import { describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => import('../support/card-primitives.ts'))

import { resolveConfig } from '../../src/config/settings.ts'
import { registerAstEdit } from '../../src/tools/ast-edit/adapter/index.ts'
import { registerAstGrep } from '../../src/tools/ast-grep/adapter/index.ts'
import { registerEdit } from '../../src/tools/edit/adapter/index.ts'
import { registerGlob } from '../../src/tools/glob/adapter/index.ts'
import { registerGrep } from '../../src/tools/grep/adapter/index.ts'
import { registerRead } from '../../src/tools/read/adapter/index.ts'
import { registerWrite } from '../../src/tools/write/adapter/index.ts'
import { zh } from '../../src/web/client/labels.ts'
import { CARD_ROWS } from '../../src/web/client/registerToolCards.ts'
import { CARD_TOOL_KEYS, type CardToolKey } from '../../src/web/contract.ts'
import { bashCardMeta } from '../../src/web/host/bash.ts'
import { execFor, imageContext, PNG_BYTES, tempDir } from '../support/tool-fixtures.ts'

/** Prints the key and its values instead of the wording, and rejects a key the dictionary lacks. */
const t = (key: string, params?: Record<string, unknown>): string => {
  if (!(key in zh)) throw new Error(`missing dictionary key: ${key}`)
  return params === undefined ? key : `${key}(${Object.values(params).join(',')})`
}

function render(tool: CardToolKey, block: Record<string, unknown>, cwd: string): string {
  const row = CARD_ROWS.find(([key]) => key === tool)![1]
  const loadImage = Object.assign(async () => 'blob:image', { peek: () => 'blob:image' })
  const useDisclosure = () => ({ expanded: true, setExpanded: () => {}, toggle: () => {} })
  const html = renderToStaticMarkup(createElement(row as never, { t, toolName: tool, block, cwd, openFile: () => {}, loadImage, useDisclosure } as never))
  return html.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&amp;', '&')
}

/** The head as a reader sees it: facts separated by dots, a link in brackets. */
const headOf = (html: string): string => html.slice(0, html.indexOf('<section>'))
  .replace(/<button[^>]*twc-link[^>]*>([^]*?)<\/button>/, '[$1]')
  .replace(/<span class="twc-sep"[^>]*><\/span>/g, ' · ').replace(/<span class="twc-totals[^>]*>/g, ' ')
  .replace(/<\/?(?:span|div|button|img)[^>]*>/g, '').replaceAll('\\', '/')

const settled = (tool: string, args: unknown, rest: Record<string, unknown>) => ({
  kind: 'tool-result', name: tool, call: { name: tool, argsRaw: JSON.stringify(args) }, content: [], isError: false, ...rest,
})

const REGISTER = { read: registerRead, write: registerWrite, edit: registerEdit, ast_edit: registerAstEdit, grep: registerGrep, glob: registerGlob, ast_grep: registerAstGrep }

/** Run a file tool the way the host does and return the settled call. */
async function run(tool: keyof typeof REGISTER, args: Record<string, unknown>, files: Record<string, string | Uint8Array> = FILES, ctx: object = {}) {
  const cwd = tempDir(files)
  let definition: any
  REGISTER[tool]({ ...ctx, tools: { register: (value: unknown) => { definition = value; return () => {} } } } as never, () => resolveConfig({}))
  const value = await definition.execute(args, execFor(cwd))
  const meta = definition.output.presentationMeta(args, value)
  // The host rejects anything that is not lossless JSON and fails the call.
  expect(JSON.parse(JSON.stringify(meta))).toStrictEqual(meta)
  return { cwd, meta, block: settled(tool, args, { content: definition.output.render(args, value), meta }) }
}

const FILES = { 'src/a.ts': 'const alpha = 1\nconst needle = 2\nconst omega = 3\n', 'src/b.ts': 'let other = 9\n' }

/** For every tool: a call, what its collapsed head says, and what its opened body shows. */
const CALLS: Array<[Exclude<CardToolKey, 'bash'>, Record<string, unknown>, string, string[]]> = [
  ['read', { path: 'src/a.ts:2:raw' }, '[src/a.ts:2:raw]', ['{"number":2,"text":"const needle = 2"}', '"lang":"typescript"']],
  ['write', { path: 'src/new.ts', content: 'a\nb\n' }, '[src/new.ts] · write.lines(2)', ['"code":"a\\nb\\n"', '"lang":"typescript"']],
  ['edit', { path: 'src/b.ts', old_string: 'other', new_string: 'changed' }, '[src/b.ts] +1 -1', ['"oldText":"let other = 9","newText":"let changed = 9"']],
  ['ast_edit', { ops: [{ pat: 'let $A = 9', out: 'let $A = 10' }], paths: ['src/b.ts'] }, '[src/b.ts] · astEdit.staged · astEdit.replacements(1)', ['let $A = 9 → let $A = 10', '"oldText":"let other = 9","newText":"let other = 10"', 'astEdit.stagedNote']],
  ['grep', { pattern: 'needle', path: 'src' }, 'needle · search.scope(src) · search.matches(1,1,1)', ['"matches":[{"lineNumber":2,"line":"const needle = 2"}]']],
  ['glob', { path: 'src/*.ts' }, 'src/*.ts · search.paths(2,2)', ['src/a.ts', 'src/b.ts']],
  ['ast_grep', { pat: 'const needle = $A', path: 'src' }, 'const needle = $A · search.scope(src) · search.matches(1,1,1)', ['"matches":[{"lineNumber":2,"line":"const needle = 2"}]']],
]

describe('a finished call', () => {
  it.each(CALLS)('%s %j shows its fact when collapsed and its data when opened', async (tool, args, head, body) => {
    const { cwd, block } = await run(tool, args)
    const html = render(tool, block, cwd)
    expect(headOf(html)).toContain(head)
    for (const text of body) expect(html).toContain(text)
    // The same call made from a PTC program gets the same card.
    expect(render(tool, { ...block, parentCallId: 'outer' }, cwd)).toBe(html)

    // A call may say what it is for; that comes first.
    const described = { name: tool, argsRaw: JSON.stringify({ ...args, description: '为了核对' }) }
    expect(headOf(render(tool, { ...block, call: described }, cwd))).toContain(` · 为了核对 · ${head}`)
  })

  it('bash shows the intent, the command, and how it ended unless that was well', () => {
    const card = (value: Record<string, unknown>, text = '') => render('bash', settled('bash', { command: 'pnpm test\necho', description: '跑测试' }, { meta: bashCardMeta(value), content: [{ type: 'text', text }] }), '/w')
    const ran = { kind: 'foreground', exitCode: 2, timedOut: false, aborted: false }
    const failed = card(ran, 'out\n[exit code: 2]')
    expect(headOf(failed)).toContain('跑测试 · pnpm test<badge terminal.exitCode(2)>')
    expect(failed).toContain('"output":"out","exitCode":2')
    expect(headOf(card({ ...ran, exitCode: 0 }))).not.toContain('<badge')
    expect(headOf(card({ ...ran, exitCode: null }, '[killed by signal: SIGKILL]'))).toContain('<badge terminal.signal(SIGKILL)>')
    expect(headOf(card({ ...ran, exitCode: null, timedOut: true }))).toContain('pnpm test<badge timedOut>')
    expect(headOf(card({ ...ran, exitCode: null, aborted: true }))).toContain('pnpm test<badge cancelled>')
    const stopped = card({ ...ran, exitCode: null, aborted: true, stoppedByUser: true }, 'half\n[stopped by the user]')
    expect(headOf(stopped)).toContain('pnpm test<badge stopped>')
    expect(stopped).toContain('"output":"half"')
    expect(headOf(card({ kind: 'background', jobId: 'bash-7' }))).toContain('pnpm test · bash.background(bash-7)')
  })

  it('counts the time of a dispatched call from its first full second', () => {
    const head = (since: number, phase = 'start') => headOf(render('grep', { kind: 'tool-call', phase, time: Date.now() - since, name: 'grep', argsRaw: '{"pattern":"needle"}' }, '/w'))
    expect(head(100)).not.toContain('elapsed')
    expect(head(12_300)).toContain('needle · elapsed.seconds(12)')
    expect(head(65_300)).toContain('elapsed.minutes(1,5)')
    expect(head(7_380_300)).toContain('elapsed.hours(2,3)')
    // Still being written by the model: it does not run yet.
    expect(head(12_300, 'preparing')).not.toContain('elapsed')
  })

  it('draws an image read as a picture, also inside another tool\'s call', async () => {
    const { cwd, block, meta } = await run('read', { path: 'pic.png' }, { 'pic.png': PNG_BYTES }, imageContext().ctx)
    // The link opens the file the engine found, whatever the call called it.
    expect(meta).toEqual({ kind: 'file', path: path.join(cwd, 'pic.png') })
    const image = { type: 'image', attachment: { attachmentId: 'sha256:1', mediaType: 'image/png', bytes: 9, width: 64, height: 64, name: 'pic.png' } }
    const withImage = { ...block, content: [...block.content.filter((part: any) => part.type === 'text'), image] }
    expect(render('read', withImage, cwd)).toContain('blob:image')
    expect(render('read', { ...withImage, parentCallId: 'outer' }, cwd)).toContain('blob:image')
    expect(render('read', withImage, cwd)).toContain('image.openFile(pic.png)')
    // An image from the web has no file to open; the picture still enlarges.
    const web = render('read', { ...withImage, meta: null, call: { name: 'read', argsRaw: '{"path":"https://example.com/pic.png"}' } }, cwd)
    expect(web).toContain('image.open(pic.png)')
    expect(web).not.toContain('twc-link')
  })
})

// These states have no card data. Each must still say what the call asked for.
describe('a call without a card', () => {
  const FACTS: Record<CardToolKey, [Record<string, unknown>, string]> = {
    ...Object.fromEntries(CALLS.map(([tool, args]) => [tool, [args, String(args.pattern ?? args.pat ?? args.path ?? args.file_path ?? (args.paths as string[])?.[0])]])),
    bash: [{ command: 'ls' }, 'ls'],
  } as never

  it.each(CARD_TOOL_KEYS)('%s: running, nested, stripped of metadata, interrupted or failed', tool => {
    const [args, fact] = FACTS[tool]
    const text = [{ type: 'text', text: 'first line\nsecond line' }]
    const states = {
      running: { kind: 'tool-call', name: tool, argsRaw: JSON.stringify(args) },
      nested: settled(tool, args, { parentCallId: 'outer', content: text }),
      bare: settled(tool, args, { content: text }),
      interrupted: settled(tool, args, { isError: true, error: { code: 'interrupted' }, content: text }),
    }
    for (const [state, block] of Object.entries(states)) {
      const html = render(tool, block, '/w')
      expect(html, state).toContain(fact)
      expect(html, state).not.toContain('sparkle')
    }
    expect(render(tool, states.running, '/w')).toContain('data-state="running"')
    expect(headOf(render(tool, states.interrupted, '/w'))).toContain('<badge stopped>')

    const failed = render(tool, settled(tool, args, { isError: true, content: text }), '/w')
    // What failed is still named, next to why.
    expect(headOf(failed)).toContain(fact)
    expect(headOf(failed)).toContain(' · first line')
    expect(failed).toContain('second line')
  })
})

describe('reads that are not a window of lines', () => {
  it.each([
    ['a directory', 'src'],
    ['a document or database', 'data.db'],
    ['a conflict listing', 'conflict.txt:conflicts'],
  ])('%s only names its file', async (_name, target) => {
    const conflict = 'a\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> x\n'
    expect((await run('read', { path: target }, { ...FILES, 'data.db': 'plain text', 'conflict.txt': conflict })).meta).toMatchObject({ kind: 'file' })
  })

  it('a file can be opened, a directory cannot', async () => {
    const link = async (target: string) => {
      const { cwd, block } = await run('read', { path: target }, { ...FILES, 'data.db': 'plain text' })
      return render('read', block, cwd).includes('twc-link')
    }
    expect(await link('data.db')).toBe(true)
    expect(await link('src')).toBe(false)
  })
})

it('an empty search still gets a card, saying there is nothing', async () => {
  for (const [tool, args] of [['grep', { pattern: 'zzz' }], ['ast_grep', { pat: 'zzz($A)', path: 'src' }], ['glob', { path: '*.rs' }]] as const) {
    const { cwd, block } = await run(tool, args)
    expect(render(tool, block, cwd), tool).toContain('search.noResults')
  }
})
