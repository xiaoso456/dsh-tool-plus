/** `read` on office documents and e-books: the text it finds, whichever way the producing program wrote the XML. */
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { packArchive } from '../../src/tools/shared/archive/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const OFFICE = 'http://schemas.openxmlformats.org'
const RELATIONSHIPS = `${OFFICE}/officeDocument/2006/relationships`

async function read(name: string, parts: Record<string, string>): Promise<string> {
  const dir = tempDir({ [name]: await packArchive('zip', Object.entries(parts)) })
  return (await executeReadTool(execFor(dir), resolveConfig({}), { path: name }, undefined as never)).text
}

/** A relationships part: ID → [kind, target]. */
const rels = (links: Record<string, [kind: string, target: string]>, prefix = ''): string => {
  const items = Object.entries(links).map(([id, [kind, target]]) => `<${prefix}Relationship Id="${id}" Type="${RELATIONSHIPS}/${kind}" Target="${target}"/>`)
  return `<${prefix}Relationships xmlns${prefix && `:${prefix.slice(0, -1)}`}="${OFFICE}/package/2006/relationships">${items.join('')}</${prefix}Relationships>`
}

/** `''` binds the format's namespace as the default one, `'x:'` to a prefix. */
const binding = (prefix: string, uri: string): string => `xmlns${prefix && `:${prefix.slice(0, -1)}`}="${uri}"`

describe('a workbook', () => {
  it.each([['', 'r'], ['x:', 'rel']])('with elements written `<%sworksheet>`', async (p, r) => {
    const main = binding(p, `${OFFICE}/spreadsheetml/2006/main`)
    const text = await read('book.xlsx', {
      'xl/workbook.xml': `<${p}workbook ${main} xmlns:${r}="${RELATIONSHIPS}"><${p}sheets><${p}sheet name="Costs" sheetId="1" ${r}:id="rId1"/></${p}sheets></${p}workbook>`,
      'xl/_rels/workbook.xml.rels': rels({ rId1: ['worksheet', 'worksheets/sheet1.xml'] }, p),
      'xl/sharedStrings.xml': `<${p}sst ${main}><${p}si><${p}t>rent</${p}t></${p}si></${p}sst>`,
      'xl/worksheets/sheet1.xml': `<${p}worksheet ${main}><${p}sheetData><${p}row><${p}c t="s"><${p}v>0</${p}v></${p}c><${p}c><${p}v>42</${p}v></${p}c></${p}row></${p}sheetData></${p}worksheet>`,
    })
    expect(text).toContain('## Costs')
    expect(text).toContain('| rent | 42 |')
  })
})

describe('a presentation', () => {
  const deck = (p: string, a: string) => {
    const names = `xmlns:${p}="${OFFICE}/presentationml/2006/main" xmlns:${a}="${OFFICE}/drawingml/2006/main"`
    const page = (root: string, text: string) =>
      `<${p}:${root} ${names}><${p}:cSld><${p}:spTree><${p}:sp><${p}:txBody><${a}:p><${a}:r><${a}:t>${text}</${a}:t></${a}:r></${a}:p></${p}:txBody></${p}:sp></${p}:spTree></${p}:cSld></${p}:${root}>`
    return {
      'ppt/presentation.xml': `<${p}:presentation ${names} xmlns:r="${RELATIONSHIPS}"><${p}:sldIdLst><${p}:sldId id="256" r:id="rId1"/><${p}:sldId id="257" r:id="rId2"/></${p}:sldIdLst></${p}:presentation>`,
      'ppt/_rels/presentation.xml.rels': rels({ rId1: ['slide', 'slides/slide1.xml'], rId2: ['slide', '/ppt/slides/slide2.xml'] }),
      'ppt/slides/slide1.xml': page('sld', 'Opening'),
      'ppt/slides/slide2.xml': page('sld', 'Budget'),
      // Only the second slide has notes, so they are the first notes part.
      'ppt/slides/_rels/slide2.xml.rels': rels({ rId1: ['notesSlide', '../notesSlides/notesSlide1.xml'] }),
      'ppt/notesSlides/notesSlide1.xml': page('notes', 'mention the rent'),
    }
  }

  it.each([['p', 'a'], ['pres', 'draw']])('with elements written `<%s:sld>`, and notes under the slide they belong to', async (p, a) => {
    const [first, second] = (await read('deck.pptx', deck(p, a))).split('<!-- Slide 2 -->')
    expect(first).toContain('# Opening')
    expect(first).not.toContain('Notes')
    expect(second).toContain('# Budget')
    expect(second).toMatch(/### Notes:\nmention the rent/)
  })
})

it.each([['', 'dc'], ['opf:', 'meta']])('an e-book with elements written `<%spackage>`', async (p, dc) => {
  const text = await read('book.epub', {
    'META-INF/container.xml': `<${p}container ${binding(p, 'urn:oasis:names:tc:opendocument:xmlns:container')}><${p}rootfiles><${p}rootfile full-path="OEBPS/content.opf"/></${p}rootfiles></${p}container>`,
    'OEBPS/content.opf': `<${p}package ${binding(p, 'http://www.idpf.org/2007/opf')} xmlns:${dc}="http://purl.org/dc/elements/1.1/"><${p}metadata><${dc}:title>Tides</${dc}:title></${p}metadata>
      <${p}manifest><${p}item id="c1" href="one.xhtml"/></${p}manifest><${p}spine><${p}itemref idref="c1"/></${p}spine></${p}package>`,
    'OEBPS/one.xhtml': '<html><body><h1>Chapter one</h1><p>The sea was calm.</p></body></html>',
  })
  expect(text).toContain('**Title:** Tides')
  expect(text).toMatch(/# Chapter one\n+The sea was calm\./)
})
