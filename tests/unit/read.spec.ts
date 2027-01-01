/**
 * `read` on local files: which lines a selector returns, what the model is told
 * about the lines it did not get, and the JSON, image and video readers.
 * URLs are in read-url.spec.ts, the edit tags in native-edit.spec.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { packArchive } from '../../src/tools/shared/archive/index.ts'
import { executeReadTool, registerRead, renderReadOutput } from '../../src/tools/read/adapter/index.ts'
import { detectImageType, execFor, imageContext, pdfBytes, pdfText, PNG_BYTES, tempDir } from '../support/tool-fixtures.ts'

/** What the model sees for `args.path` in `dir`. */
async function read(dir: string, target: string, exec: unknown = execFor(dir)): Promise<string> {
  return renderReadOutput(await executeReadTool(exec, resolveConfig({}), { path: target }, undefined as never))
}

const rows = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `row-${String(from + i).padStart(3, '0')}`)

describe('line selectors', () => {
  const dir = tempDir({ 'n.txt': `${rows(1, 100).join('\n')}\n`, 'n.txt.bak': 'x' })

  // Outside :raw a range also shows one line before it and three after it.
  it.each([
    ['95', rows(94, 100)],
    ['95-', rows(94, 100)],
    ['10-12', rows(9, 15)],
    ['10+3', rows(9, 15)],
    ['-5', rows(95, 100)],
    ['19,59', ['row-019', 'row-059']],
    ['17:raw', ['row-017']],
    ['97-:raw', rows(97, 100)],
    ['-3:raw', rows(98, 100)],
    ['raw:-300', rows(1, 100)],
  ])('`:%s` returns those lines', async (selector, expected) => {
    expect((await read(dir, `n.txt:${selector}`)).match(/row-\d{3}/g)).toEqual(expected)
  })

  it.each([
    ['raw', 'l1\nl2\nl3\nl4\n'],
    ['raw:1-4', 'l1\nl2\nl3\nl4\n'],
    ['raw:2-2', 'l2\n'],
    ['raw:1-1,3-4', 'l1\nl3\nl4\n'],
  ])('`:%s` is exactly the selected bytes', async (selector, bytes) => {
    const files = tempDir({ 'a.txt': 'l1\nl2\nl3\nl4\n', 'open.txt': 'l1\nl2\nl3\nl4' })
    expect(await read(files, `a.txt:${selector}`)).toBe(bytes)
    expect(await read(files, `open.txt:${selector}`)).toBe(bytes.replace(/l4\n$/, 'l4'))
  })

  it.each([
    ['an ordinary', 20],
    ['a very large', 60_000],
  ])('a range that opens a block shows where it closes, in %s file', async (_, functions) => {
    const source = Array.from({ length: functions }, (_, i) => `function f${i}() {\n  a${i}()\n  b()\n  c()\n  d()\n  e()\n} // end ${i}\n`)
    const text = await read(tempDir({ 'code.js': source.join('') }), 'code.js:8-9')
    expect(text).toContain('function f1() {')
    expect(text).toContain('} // end 1')
    expect(text).not.toContain('e()')
  })

  it('a file whose name looks like a selector wins over the selector', async () => {
    const files = tempDir({ 'n.txt': 'plain' })
    // On NTFS this writes an alternate data stream of n.txt, which is just as readable.
    fs.writeFileSync(path.join(files, 'n.txt:-5'), 'literal file wins\n')
    expect(await read(files, 'n.txt:-5')).toContain('literal file wins')
  })
})

describe('line endings', () => {
  const crlf = 'id,state\r\n1,open\r\n2,strict\r\n3,strict\r\n'
  const dir = tempDir({
    'crlf.csv': crlf, 'lf.csv': crlf.replaceAll('\r', ''), 'open.csv': crlf.slice(0, -2), 'bom.csv': `\uFEFF${crlf}`,
    'lone.txt': '1\r1\n2\n3\n4\n', 'blank.txt': 'a\n\n', 'block.js': 'if (a) {\n  b()\n  c()\n  d()\n  e()\n  f()\n}',
  })
  const output = (target: string, config: Config = {}) => executeReadTool(execFor(dir), resolveConfig(config), { path: target }, undefined as never)

  it.each(['crlf.csv', 'lf.csv', 'open.csv', 'bom.csv', 'lone.txt', 'blank.txt'])('a whole read of %s is the file', async name => {
    const file = fs.readFileSync(path.join(dir, name), 'utf8')
    expect((await output(name)).text).toBe(file)
    expect((await output(`${name}:raw`)).text).toBe(file)
  })

  it.each([
    ['crlf.csv:2-2', 'id,state\r\n1,open\r\n2,strict\r\n3,strict\r\n'],
    ['open.csv:-1', '2,strict\r\n3,strict'],
    ['lf.csv:-1', '2,strict\n3,strict\n'],
    // Several ranges: the engine joins these lines itself, with LF, as upstream does.
    ['crlf.csv:1,4', 'id,state\n…\n3,strict\n'],
    ['open.csv:1,4', 'id,state\n…\n3,strict'],
    ['lone.txt:1,4', '1\r1\n…\n4\n'],
    ['crlf.csv:raw:3-3', '2,strict\r\n'],
    // The line that closes the block is the file's last, and has no line ending.
    ['block.js:1-1', 'if (a) {\n  b()\n  c()\n  d()\n…\n}'],
  ])('`%s` ends as its last line does', async (target, expected) => {
    expect((await output(target)).text).toBe(expected)
  })

  it.each([
    ['', 'a\r\nb\r\nc\r\nd\r\n'],
    [':1,4', 'a\r\n…\nd\r\n'],
  ])('a file inside an archive keeps them too (`%s`)', async (selector, expected) => {
    const zip = tempDir({ 'x.zip': await packArchive('zip', [['a.txt', 'a\r\nb\r\nc\r\nd\r\n']]) })
    expect(await read(zip, `x.zip:a.txt${selector}`)).toBe(expected)
  })

  it('the card gets no empty row from the last line ending', async () => {
    const { display } = await output('lf.csv')
    expect(display?.text.split('\n')).toHaveLength(4)
    expect(display?.lineNumbers).toEqual([1, 2, 3, 4])
  })

  it('a page that stops early still ends its last line', async () => {
    const paged = tempDir({ 'a.txt': `${rows(1, 400).join('\n')}\n` })
    const { text, truncated } = await executeReadTool(execFor(paged), resolveConfig({}), { path: 'a.txt' }, undefined as never)
    expect(truncated).toBe(true)
    expect(text).toBe(`${rows(1, 300).join('\n')}\n`)
  })
})

describe('what the model is told', () => {
  it('nothing extra when the whole file fits', async () => {
    const out = await executeReadTool(execFor(tempDir({ 'a.txt': 'hello\n' })), resolveConfig({}), { path: 'a.txt' }, undefined as never)
    expect(out.notice).toBeUndefined()
    expect(renderReadOutput(out)).toBe(out.text)
  })

  it('that lines were cut, or that the file goes on', async () => {
    const dir = tempDir({
      'wide.txt': 'A'.repeat(2_000),
      'long.log': Array.from({ length: 20_001 }, (_, i) => `line-${i}`).join('\n'),
      'budget.txt': `one\n${`${'x'.repeat(2_000)}\n`.repeat(100)}`,
    })
    expect(await read(dir, 'wide.txt')).toMatch(/Some lines truncated to \d+ chars/)
    expect(await read(dir, 'long.log')).toMatch(/Showing lines \d+-\d+ of 20001/)
    const long = tempDir({ 'long.txt': `${rows(1, 900).join('\n')}\n`, 'huge.txt': 'a line of a file too big to scan\n'.repeat(200_000) })
    expect(await read(long, 'long.txt:1-2,10-')).toMatch(/\[Range 10- stopped before line 310 at the 300-line limit \(900 lines total\)\. Use :310- to continue\]/)
    expect(await read(long, 'long.txt:1-2,700-')).not.toContain('to continue')
    expect(await read(long, 'long.txt:1-2,700-950')).not.toContain('to continue')
    expect(await read(long, 'huge.txt:1-2,10-')).toMatch(/\[Range 10- stopped before line 310 at the 300-line limit \(6\.\dMB total; not scanned to EOF\)/)
    expect(await read(dir, 'budget.txt:raw:1-1,3-90')).toMatch(/\[Range 3-90 stopped before line \d+ at the read budget\. Use :raw:\d+-90 to continue\]/)
  })

  // Above 4 MB the scan stops with the page, so the notice cannot know the line count.
  it.each([['', ''], ['a file too big to scan', `${'tail\n'.repeat(1_000_000)}`]])('the start of a line longer than a page, and how to see more of it %s', async (_size, tail) => {
    const dir = tempDir({ 'min.js': `one\n${'a'.repeat(200_000)}NEEDLE${'中'.repeat(100_000)}\nthree\n${tail}` })
    const page = await read(dir, 'min.js:1-3')
    expect(page).toMatch(/^one\na{768}…\nthree/)
    const advice = /Use :(raw:2-2) to read line 2 uncut, byte-capped at 50\.0KB/.exec(page)![1]!

    const raw = await read(dir, `min.js:${advice}`)
    expect(raw).toMatch(/^a{51200}\n\n\[Showing line 2 \(partial, 50\.0KB of 488\.3KB\)[^\]]*\]$/)
    expect(raw).not.toContain('to continue')
  })

  it('where to go on, so that every line is shown once and no page is oversized', async () => {
    const dir = tempDir({ 'wide.csv': Array.from({ length: 200 }, (_, i) => `#${i + 1},${'中'.repeat(i % 3 ? 400 : 3_000)}`).join('\n') })
    const seen: number[] = []
    for (let next: string | undefined = 'raw:1-', pages = 0; next !== undefined && pages < 30; pages++) {
      const page = await read(dir, `wide.csv:${next}`)
      expect(Buffer.byteLength(page)).toBeLessThan(52_000)
      seen.push(...[...page.matchAll(/^#(\d+),/gm)].map(match => Number(match[1])))
      const more = /Use :(\d+) to continue/.exec(page)?.[1]
      next = more === undefined ? undefined : `raw:${more}-`
    }
    expect(seen).toEqual(Array.from({ length: 200 }, (_, i) => i + 1))

    const shown = await read(dir, 'wide.csv')
    expect(Buffer.byteLength(shown)).toBeLessThan(52_000)
    expect(shown).toMatch(/Showing lines 1-\d+ of 200 \([\d.]+KB limit\)/)
  })

  it('the requested line, even when the context line above it is too long to fit', async () => {
    const dir = tempDir({ 'a.txt': `first\n${'x'.repeat(300_000)}\nthe one I asked for\nlast` })
    expect(await read(dir, 'a.txt:3-3')).toContain('the one I asked for')
  })

  it('that it keeps getting the same output, until the file changes', async () => {
    const dir = tempDir({ 'a.txt': 'same' })
    const exec = execFor(dir)
    const reads = []
    for (let i = 0; i < 3; i++) reads.push(await read(dir, 'a.txt', exec))
    expect(reads.map(text => text.includes('identical output 3 times'))).toEqual([false, false, true])
    fs.writeFileSync(path.join(dir, 'a.txt'), 'changed')
    expect(await read(dir, 'a.txt', exec)).not.toContain('identical output')
  })

  it('where the conflict blocks are, with :conflicts', async () => {
    const dir = tempDir({ 'c.py': 'a\n<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\nb\n' })
    const text = await read(dir, 'c.py:conflicts')
    expect(text).toContain('1 unresolved conflict')
    expect(text).toMatch(/#1\s+L2-6/)
  })
})

it('declares itself safe to run concurrently unless switched off', () => {
  const definition = (config: Config): any => {
    let registered: unknown
    registerRead({ tools: { register: (tool: unknown) => { registered = tool; return () => {} } } } as never, () => resolveConfig(config))
    return registered
  }
  expect(definition({}).isConcurrencySafe({ path: 'x' })).toBe(true)
  expect(definition({ readConcurrentSafe: false }).isConcurrencySafe({ path: 'x' })).toBe(false)
})

// jq is a builtin of the plugin's own shell, not an external program.
describe('JSON queries', () => {
  const dir = tempDir({
    'data.json': JSON.stringify([{ name: 'a&b' }, { name: 'a+b' }]),
    'rows.jsonl': '{"n":1}\n{"n":2}\n{"n":3}\n',
    'plain.json': '{\n  "a": 1\n}\n',
  })

  it.each([
    ['data.json?q=.[].name', '"a&b"\n"a+b"'],
    ['data.json?q=.[].name&raw=true', 'a&b\na+b'],
    ['data.json?q=.[]&compact=true', '{"name":"a&b"}\n{"name":"a+b"}'],
    ['data.json?q=.[0]', '{\n  "name": "a&b"\n}'],
    ['data.json?q=.[]|select(.name=="a+b").name', '"a+b"'],
    ['data.json?q=.[]%7Cselect(.name%3D%3D%22a%26b%22).name', '"a&b"'],
    ['rows.jsonl?q=select(.n>1).n', '2\n3'],
  ])('%s', async (target, expected) => {
    expect(await read(dir, target)).toBe(expected)
  })

  it('pages with limit, and reports a bad filter', async () => {
    expect(await read(dir, 'rows.jsonl?q=.n&limit=2')).toMatch(/^1\n2\n[^]*offset=2 to continue/)
    await expect(read(dir, 'data.json?q=.[|')).rejects.toThrow(/jq|JSON/i)
  })

  it('shows the start of a result that is one line longer than a page', async () => {
    const wide = tempDir({ 'a.json': JSON.stringify({ blob: 'x'.repeat(80_000) }) })
    expect(await read(wide, 'a.json?q=.blob')).toMatch(/^"x{50000,}\n\n\[Showing line 1 \(partial, 50\.0KB of 78\.1KB\) of 1\]$/)
  })

  it('leaves a .json without a query to the text reader', async () => {
    expect(await read(dir, 'plain.json')).toBe('{\n  "a": 1\n}\n')
  })
})

const solidPng = (side: number): Promise<Buffer> =>
  sharp({ create: { width: side, height: side, channels: 3, background: { r: 200, g: 30, b: 90 } } }).png().toBuffer()

/** Reads an image with a host that can take one unless `host` says otherwise. */
async function readImage(files: Record<string, string | Uint8Array>, target: string, config: Config = {}, host = imageContext()) {
  const out = await executeReadTool(execFor(tempDir(files)), resolveConfig(config), { path: target }, host.ctx)
  return { out, saved: host.saved }
}

describe('images', () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="red"/></svg>'

  // The store only accepts bytes that match the declared type, so "saved" means "a real image".
  it.each<[string, Record<string, string | Uint8Array>, string]>([
    ['a PNG', { 'pic.png': PNG_BYTES }, 'pic.png'],
    ['a PNG named .txt', { 'pic.txt': PNG_BYTES }, 'pic.txt'],
    ['an SVG with :img', { 'pic.svg': SVG }, 'pic.svg:img'],
    ['a gzipped SVG with :img', { 'pic.svgz': gzipSync(SVG) }, 'pic.svgz:img'],
  ])('%s is attached', async (_name, files, target) => {
    const { out, saved } = await readImage(files, target)
    expect(out.image?.attachmentId).toMatch(/^sha256:/)
    expect(out.text).toContain('<type>image</type>')
    expect(saved).toHaveLength(1)
  })

  it('an SVG is text by default, and :img refuses what is already an image', async () => {
    expect((await readImage({ 'pic.svg': SVG }, 'pic.svg')).out.text).toContain('<svg')
    await expect(readImage({ 'pic.png': PNG_BYTES }, 'pic.png:img')).rejects.toThrow(/only rasterizes \.svg and \.svgz/)
  })

  it.each([
    ['no attachment store', {}, imageContext({ attachments: false }), 'no attachment store mounted'],
    ['a text-only model', {}, imageContext({ vision: false }), 'does not accept image input'],
    ['images switched off', { imagesBlockImages: true }, imageContext(), 'Image reading is disabled.'],
  ])('%s: explains instead of attaching', async (_name, config, host, reason) => {
    const { out, saved } = await readImage({ 'pic.png': PNG_BYTES }, 'pic.png', config, host)
    expect(out.image).toBeUndefined()
    expect(out.text).toContain(reason)
    expect(saved).toHaveLength(0)
  })

  it('a rejection from the store becomes advice', async () => {
    const host = imageContext()
    host.ctx.get('attachments').saveImage = async () => { throw Object.assign(new Error('side too large'), { code: 'IMAGE_DIMENSION_TOO_LARGE' }) }
    await expect(readImage({ 'pic.png': PNG_BYTES }, 'pic.png', {}, host)).rejects.toThrow(/exceeds the 8192px limit; downscale/)
  })

  it('honours the size, dimension and WebP settings', async () => {
    const pic = await solidPng(300)
    await expect(readImage({ 'pic.png': pic }, 'pic.png', { imagesInputMaxBytes: pic.length - 1 })).rejects.toThrow(/Image file too large/)

    const resized = await readImage({ 'pic.png': pic }, 'pic.png', { imagesResizeMaxSide: 100, imagesResizeMinSide: 50 })
    expect(await sharp(resized.saved[0]!.data).metadata()).toMatchObject({ width: 100, height: 100, format: 'webp' })

    const noWebp = await readImage({ 'pic.png': pic }, 'pic.png', { imagesResizeMaxSide: 100, imagesResizeMinSide: 50, imagesExcludeWebp: true })
    expect(detectImageType(noWebp.saved[0]!.data)).not.toBe('image/webp')
  })
})

describe('a PDF page as a picture', () => {
  /** A page that is one colour and has no text, like a scan. */
  const scan = (rgb: string): string => `${rgb} rg 0 0 612 792 re f`
  const TEXT = 'Quarterly report with enough words in it to count as a converted document'
  const DOC = pdfBytes([pdfText(TEXT), scan('1 0 0'), scan('0 0 1')])
  const colourOf = async (data: Uint8Array): Promise<string> => {
    const { channels } = await sharp(data).stats()
    const [r, g, b] = channels.map(channel => channel.mean > 128)
    return r && g && b ? 'white' : r ? 'red' : b ? 'blue' : 'other'
  }

  it.each([
    ['doc.pdf:page2.png', 'red'],
    ['doc.pdf:page3.png', 'blue'],
    ['doc.pdf:p3-img0.png', 'blue'],
    ['doc.pdf:PAGE_2.PNG', 'red'],
    ['doc.pdf:page1.png', 'white'],
    ['doc.pdf:', 'white'],
  ])('%s', async (target, colour) => {
    const { out, saved } = await readImage({ 'doc.pdf': DOC }, target)
    expect(out.text).toContain('<type>image</type>')
    expect(saved).toHaveLength(1)
    expect(await colourOf(saved[0]!.data)).toBe(colour)
    // What the card opens is the document, not the temporary picture.
    expect(out.source?.value).toMatch(/doc\.pdf$/)
    const { width, height } = await sharp(saved[0]!.data).metadata()
    expect([width, height]).toEqual([675, 874])
  })

  it('is what reading a scanned PDF points to', async () => {
    const files = { 'doc.pdf': pdfBytes([scan('1 0 0'), scan('0 0 1')]) }
    const { out, saved } = await readImage(files, 'doc.pdf')
    expect(saved).toHaveLength(0)
    expect(out.text).toContain('PDF pages 1, 2.')
    const example = out.text.match(/\(e\.g\. `(doc\.pdf:page\d+\.png)`\)/)?.[1]
    expect(await colourOf((await readImage(files, example!)).saved[0]!.data)).toBe('red')
  })

  it('leaves line ranges and other files alone', async () => {
    const lines = await readImage({ 'doc.pdf': DOC }, 'doc.pdf:1-1')
    expect(lines.out.text).toContain(TEXT)
    expect(lines.saved).toHaveLength(0)
    await expect(readImage({ 'a.txt': 'x' }, 'a.txt:page1.png')).rejects.toThrow(/not found/)
  })

  it('finds the file by its name alone, as other reads do', async () => {
    const { out, saved } = await readImage({ 'sub/doc.pdf': DOC }, 'doc.pdf:page3.png')
    expect(out.text).toContain('sub/doc.pdf')
    expect(await colourOf(saved[0]!.data)).toBe('blue')
  })

  it('says how many pages there are when asked for one past the end', async () => {
    await expect(readImage({ 'doc.pdf': DOC }, 'doc.pdf:page9.png')).rejects.toThrow(/page 9 is out of range: the document has 3 pages/)
  })

  it('explains itself to a text-only model', async () => {
    const { out, saved } = await readImage({ 'doc.pdf': DOC }, 'doc.pdf:page2.png', {}, imageContext({ vision: false }))
    expect(out.text).toContain('does not accept image input')
    expect(saved).toHaveLength(0)
  })

  describe('of a file the built-in renderer cannot read', () => {
    const DAMAGED = { 'doc.pdf': '%PDF-1.4 not really' }
    const saved = { PATH: process.env.PATH, NODE_OPTIONS: process.env.NODE_OPTIONS }
    afterEach(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value })

    it('names what could be installed', async () => {
      process.env.PATH = tempDir()
      await expect(readImage(DAMAGED, 'doc.pdf:page1.png')).rejects.toThrow(/could not render PDF page 1 \(.+\).*Install poppler-utils/s)
    })

    it('uses an installed program', async () => {
      // Node under another name, made to act before it looks at its arguments.
      const bin = tempDir({
        'fake.cjs': `const args = process.argv; if (args.at(-1) === '7') { console.error('no such page'); process.exit(3) }
          require('fs').writeFileSync(args[args.indexOf('-o') + 1], Buffer.from('${PNG_BYTES.toString('base64')}', 'base64')); process.exit(0)`,
      })
      fs.copyFileSync(process.execPath, path.join(bin, process.platform === 'win32' ? 'mutool.exe' : 'mutool'))
      process.env.PATH = bin
      process.env.NODE_OPTIONS = `--require ${path.join(bin, 'fake.cjs').replaceAll('\\', '/')}`
      expect((await readImage(DAMAGED, 'doc.pdf:page1.png')).saved).toHaveLength(1)
      await expect(readImage(DAMAGED, 'doc.pdf:page7.png')).rejects.toThrow(/mutool could not render PDF page 7 \(exit 3\): no such page/)
    })
  })

  it('leaves no temporary files behind', async () => {
    const left = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('omp-pdf-page-'))
    const before = left()
    await readImage({ 'doc.pdf': DOC }, 'doc.pdf:page2.png')
    expect(left()).toEqual(before)
  })
})

const hasFfmpeg = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version'], { stdio: 'ignore' }).status === 0)
describe.skipIf(!hasFfmpeg)('video (needs ffmpeg)', () => {
  it('shows a preview grid, or the frame a selector names', async () => {
    const clip = path.join(tempDir(), 'clip.mp4')
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10:duration=2', '-pix_fmt', 'yuv420p', clip])
    const files = { 'clip.mp4': fs.readFileSync(clip) }
    for (const [target, title] of [
      ['clip.mp4', 'Video preview grid: clip.mp4'],
      ['clip.mp4:5', 'Video frame: clip.mp4 (frame 5)'],
      ['clip.mp4:1s', 'Video frame: clip.mp4 @ 1s'],
    ] as const) {
      const { out, saved } = await readImage(files, target)
      expect(out.text).toContain(title)
      expect(saved).toHaveLength(1)
    }
  })
})
