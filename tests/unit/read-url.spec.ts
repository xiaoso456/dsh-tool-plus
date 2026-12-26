/**
 * URL reads end to end against a loopback server: what `read` and `grep` show
 * for a page, a selector, a file download and a failure, plus the transport
 * rules (redirects, cookies, retries) and the browser fallback.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { executeGrepTool } from '../../src/tools/grep/adapter/index.ts'
import { ensureChromiumExecutable } from '../../src/tools/omp/browser/launch.ts'
import { sharedBrowser } from '../../src/tools/omp/web/browse.ts'
import { HttpSession } from '../../src/tools/omp/web/http-session.ts'
import { isPublicUrl } from '../../src/tools/omp/web/public-host.ts'
import { executeReadTool, renderReadOutput } from '../../src/tools/read/adapter/index.ts'
import { execFor, imageContext, PNG_BYTES, serve, tempDir } from '../support/tool-fixtures.ts'

const LINES = Array.from({ length: 400 }, (_, i) => `line${i + 1}`).join('\n') + '\n'
const ARTICLE = `<!doctype html><html><head><title>Doc</title></head><body><article><h1>Hello URL</h1>
<p>${'This paragraph is long enough to count as real page content. '.repeat(6)}</p>
<p>needle_here too.</p></article></body></html>`
/** The visible text exists only after the script has run. */
const JS_PAGE = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div>
<script>document.getElementById('root').textContent = 'rendered-by-js. ' + 'Text the page script injects at runtime. '.repeat(6)</script>
</body></html>`
const PDF_TEXT = 'Quarterly report with enough words in it to count as a converted document'
const NOTEBOOK = JSON.stringify({
  cells: [{ cell_type: 'markdown', metadata: {}, source: ['# From a notebook'] }],
  metadata: {}, nbformat: 4, nbformat_minor: 5,
})

/** The smallest PDF with a line of text long enough to count as converted. */
function pdfBytes(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj${object}endobj\n`
    return String(offset).padStart(10, '0')
  })
  const table = ['0000000000 65535 f ', ...offsets.map(offset => `${offset} 00000 n `)].join('\n')
  return Buffer.from(`${body}xref\n0 6\n${table}\ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF`)
}

function sqliteBytes(): Buffer {
  const file = path.join(tempDir(), 'x.db')
  const db = new DatabaseSync(file)
  db.exec('create table people (id integer)')
  db.close()
  return fs.readFileSync(file)
}

type Page = [contentType: string, body: string | Uint8Array, headers?: Record<string, string>]
let origin = ''
let pages: Record<string, Page> = {}

beforeAll(async () => {
  pages = {
    '/lines.txt': ['text/plain; charset=utf-8', LINES],
    '/minified.txt': ['text/plain', 'x'.repeat(200_000)],
    '/doc.html': ['text/html; charset=utf-8', ARTICLE],
    '/app': ['text/html; charset=utf-8', JS_PAGE],
    '/pixel.png': ['image/png', PNG_BYTES],
    '/fake.png': ['image/png', 'not an image'],
    '/data.sqlite': ['application/octet-stream', sqliteBytes()],
    '/book.ipynb': ['application/octet-stream', NOTEBOOK],
    '/blob.gz': ['application/gzip', gzipSync('not a tar')],
    '/blob.bin': ['application/octet-stream', new Uint8Array([0, 1, 2, 0, 255, 254])],
    '/report/42': ['application/pdf', pdfBytes(PDF_TEXT)],
    '/download': ['application/octet-stream', pdfBytes(PDF_TEXT)],
    '/attachment': ['application/octet-stream', pdfBytes(PDF_TEXT), { 'content-disposition': 'attachment; filename="=?utf-8?Q?report.pdf?="' }],
    '/empty.txt': ['text/plain', ''],
    '/structure/A8:59': ['text/plain; charset=utf-8', 'residue 59 of chain A8\n'],
    '/clip.mp4': ['video/mp4', new Uint8Array(4096)],
  }
  origin = await serve((req, res) => {
    const page = pages[new URL(req.url!, 'http://x').pathname]
    if (!page) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('missing')
    res.writeHead(200, { 'content-type': page[0], ...page[2] }).end(page[1])
  })
})

/** Reads stay off the browser unless a test is about it, so they cost no launch. */
async function read(target: string, config: Config = {}, ctx: unknown = undefined): Promise<any> {
  const cfg = resolveConfig({ browserReaderEnabled: false, ...config })
  return executeReadTool(execFor(tempDir()), cfg, { path: origin + target }, ctx as never)
}

const lineNumbers = (text: string): number[] => [...text.matchAll(/^(?:\d+[:|]\s*)?line(\d+)$/gm)].map(match => Number(match[1]))

describe('pages', () => {
  it('renders HTML as Markdown under a header, and returns the source untouched with :raw', async () => {
    const page = (await read('/doc.html')).text
    expect(page).toContain(`URL: ${origin}/doc.html`)
    expect(page).toContain('title: Doc')
    expect(page).toContain('# Hello URL')
    expect(page).not.toContain('<article>')
    expect((await read('/doc.html:raw')).text).toBe(ARTICLE)
  })

  it.each([
    [':17:raw', [17]],
    [':17-20:raw', [17, 18, 19, 20]],
    [':17,20:raw', [17, 20]],
    [':-3:raw', [398, 399, 400]],
    [':398-', [397, 398, 399, 400]], // outside :raw with the line before it
    [':17,59', [17, 59]],
  ])('%s selects the page\'s own lines', async (selector, expected) => {
    expect(lineNumbers((await read(`/lines.txt${selector}`)).text)).toEqual(expected)
  })

  it('says where to go on, in the numbering the selector uses', async () => {
    const shown: number[] = []
    for (let next = '', pages = 0; pages < 3; pages++) {
      const text = renderReadOutput(await read(`/lines.txt${next}`))
      shown.push(...lineNumbers(text))
      const more = /Use :(\d+) to continue/.exec(text)?.[1]
      if (!more) break
      next = `:${more}-`
    }
    expect([...new Set(shown)]).toEqual(Array.from({ length: 400 }, (_, i) => i + 1))
  })

  it.each([
    ['/nowhere:3-5', /Method: failed\nNotes: .*404/],
    ['/nowhere:raw:3-5', /Method: failed\nNotes: .*404/],
    ['/empty.txt:raw', /URL: .*\/empty\.txt/],
    ['/structure/A8:59', /^\[Read the literal URL .*A8:59 [^]*residue 59 of chain A8/],
    ['/lines.txt:900', /Line 900 is beyond end of URL output \(400 lines total\)/],
  ])('%s has no such lines, and the result says why', async (target, expected) => {
    expect((await read(target)).text).toMatch(expected)
  })

  it('stops at readDefaultLimit, and still shows the start of a one-line page', async () => {
    expect((await read('/lines.txt')).text).toContain('line200')
    expect((await read('/lines.txt', { readDefaultLimit: 50 })).text).not.toContain('line200')
    expect((await read('/minified.txt:raw')).text).toMatch(/^x{1000}/)
  })

  it('names the reason when nothing could be read', async () => {
    expect((await read('/nowhere')).text).toMatch(/Method: failed\nNotes: .*404/)
    const { text } = await executeReadTool(execFor(tempDir()), resolveConfig({ browserReaderEnabled: false }), { path: 'http://127.0.0.1:1/' }, undefined as never)
    expect(text).toMatch(/Method: failed\nNotes: .*(ECONNREFUSED|bad port)/)
  })
})

describe('downloads', () => {
  it.each([
    ['/data.sqlite', 'sqlite', 'people'],
    ['/book.ipynb', 'notebook', '# From a notebook'],
    ['/blob.gz', 'archive', 'data (9B)'],
    ['/blob.bin', 'binary', '[Binary content: application/octet-stream, 6'],
    ['/report/42', 'markit', PDF_TEXT],
    ['/download', 'markit', PDF_TEXT],
    ['/attachment', 'markit', PDF_TEXT],
    ['/clip.mp4', 'binary', '[Binary content: video/mp4, unknown size]'],
    ['/fake.png', 'image-invalid', 'not a valid image'],
  ])('%s is shown as %s', async (target, method, expected) => {
    const { text } = await read(target)
    expect(text).toContain(`Method: ${method}`)
    expect(text).toContain(expected)
  })

  it('attaches an image when the host can take it, and says why otherwise', async () => {
    const vision = imageContext()
    const attached = await read('/pixel.png', {}, vision.ctx)
    expect(attached.image.attachmentId).toMatch(/^sha256:/)
    expect(attached.text).toContain('<type>image</type>')
    expect(vision.saved).toHaveLength(1)

    const blind = imageContext({ vision: false })
    const refused = await read('/pixel.png', {}, blind.ctx)
    expect(refused.image).toBeUndefined()
    expect(refused.text).toContain('does not accept image input')
    expect(blind.saved).toHaveLength(0)

    const storeless = await read('/pixel.png', {}, imageContext({ attachments: false }).ctx)
    expect(storeless.image).toBeUndefined()
    expect(storeless.text).toContain('Method: image-metadata')
  })
})

describe('grep on a URL', () => {
  const grep = (pattern: string, target = '/doc.html') => executeGrepTool(
    execFor(tempDir()), resolveConfig({ browserReaderEnabled: false }), { pattern, path: origin + target },
  )

  it('searches the rendered page', async () => {
    expect((await grep('needle_here')).matchCount).toBe(1)
    expect((await grep('definitely_not_there')).matchCount).toBe(0)
  })

  it('fails instead of reporting no matches when the page cannot be read', async () => {
    await expect(grep('x', '/nowhere')).rejects.toThrow(/Cannot search http.*404/)
  })
})

describe('leaving the machine', () => {
  it('fetchEnabled off blocks every tool that takes a URL', async () => {
    const off = { fetchEnabled: false }
    await expect(read('/lines.txt', off)).rejects.toThrow(/URL reads are disabled/)
    await expect(read('/lines.txt:5', off)).rejects.toThrow(/URL reads are disabled/)
    await expect(executeGrepTool(execFor(tempDir()), resolveConfig(off), { pattern: 'x', path: `${origin}/doc.html` }))
      .rejects.toThrow(/URL reads are disabled/)
  })

  it.each([
    ['http://wiki.corp/page', ['wiki.corp']],
    ['http://10.1.2.3/page', ['10.1.2.3']],
    ['https://example.com/page', ['example.com', 'r.jina.ai']],
    // Redirected onto the internal network: the page's own address is what a reader would be sent.
    ['https://example.com/to-wiki', ['example.com', 'wiki.corp']],
  ])('with Jina as the chosen reader, %s is requested from %j', async (url, hosts) => {
    const request = vi.spyOn(HttpSession.prototype, 'request').mockImplementation(async options => (
      { url: options.url.replace('example.com/to-wiki', 'wiki.corp/page'), status: 200, headers: [{ name: 'content-type', value: 'text/html' }], body: Buffer.from(ARTICLE) }))
    try {
      await executeReadTool(execFor(tempDir()), resolveConfig({ browserReaderEnabled: false, fetchReader: 'jina' }), { path: url }, undefined as never)
      expect([...new Set(request.mock.calls.map(([options]) => new URL(options.url).hostname))].sort()).toEqual(hosts)
    } finally {
      request.mockRestore()
    }
  })

  it('tells public hosts from internal ones', () => {
    const verdicts = (hosts: string[]) => hosts.filter(host => isPublicUrl(`http://${host}/`))
    expect(verdicts(['example.com', '8.8.8.8', '[2606:4700::1111]'])).toHaveLength(3)
    expect(verdicts([
      'localhost', 'wiki', 'nas.local', 'git.corp', '127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '[::1]', '[fd00::1]', '[fe80::1]', '[::ffff:10.0.0.1]',
    ])).toEqual([])
  })
})

describe('HttpSession', () => {
  it('keeps cookies through a redirect but drops credentials on another origin', async () => {
    const seen: Array<Record<string, unknown>> = []
    const other = await serve((req, res) => { seen.push(req.headers); res.end('other') })
    const start = await serve((req, res) => {
      if (req.url === '/login') return void res.writeHead(302, { location: '/home', 'set-cookie': ['sid=1; Path=/', 'gone=1; Max-Age=0'] }).end()
      if (req.url === '/home') { seen.push(req.headers); return void res.writeHead(302, { location: other }).end() }
      res.end()
    })
    const response = await new HttpSession().request({
      url: `${start}/login`, headers: [{ name: 'authorization', value: 'Bearer secret' }], timeoutMs: 5_000,
    })
    expect(response.body?.toString()).toBe('other')
    expect(seen[0]).toMatchObject({ cookie: 'sid=1', authorization: 'Bearer secret' })
    expect(seen[1]!.authorization).toBeUndefined()
  })

  it.each([[0, 30], [40, 40], [900, 45]])('a timeout setting of %i gives each request %i seconds', async (fetchMaxTimeoutSeconds, seconds) => {
    const request = vi.spyOn(HttpSession.prototype, 'request')
    await read('/lines.txt', { fetchMaxTimeoutSeconds })
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: seconds * 1000 }))
    request.mockRestore()
  })

  it('retries a rate limit once, caps the body, and reports a timeout instead of throwing', async () => {
    let calls = 0
    const limited = await serve((_req, res) => void (++calls === 1 ? res.writeHead(429, { 'retry-after': '0' }).end() : res.end('x'.repeat(5_000))))
    const capped = await new HttpSession().request({ url: limited, maxBytes: 100, timeoutMs: 5_000 })
    expect(capped).toMatchObject({ status: 200, truncated: true })
    expect(capped.body).toHaveLength(100)

    const silent = await serve(() => {})
    const timedOut = await new HttpSession().request({ url: silent, timeoutMs: 100 })
    expect(timedOut).toMatchObject({ status: 0, error: expect.stringMatching(/timeout/i) })
  })
})

const hasBrowser = await ensureChromiumExecutable() !== undefined
describe.skipIf(!hasBrowser)('browser rendering (needs Chrome, Edge or Chromium)', () => {
  afterAll(() => sharedBrowser.close())

  it('runs page scripts when plain HTML has nothing to show, unless switched off', async () => {
    expect((await read('/app')).text).not.toContain('rendered-by-js.')
    expect((await read('/app', { browserReaderEnabled: true })).text).toContain('rendered-by-js.')

    // The next page gets a new browser when the idle one has been closed.
    await sharedBrowser.close()
    const again = await sharedBrowser.load(`${origin}/app`, { timeoutMs: 20_000 })
    expect(again.body?.toString()).toContain('rendered-by-js.')
  }, 60_000)
})
