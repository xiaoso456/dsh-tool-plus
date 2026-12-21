/**
 * PTC (Code Mode) subcall images still get the read row's image card.
 *
 * DSH dispatches PTC dispatch children through the same `tool.call.toolview`
 * slot as root calls, with the Gateway-authorized `loadImage` loader attached
 * to the nested view too. Our `read` tool replaces the shipped `read_image`
 * (which is the shipped view that renders images inside PTC subcalls), so a
 * nested `read` of an image must reach the image branch — not the generic
 * card that drops the thumbnail and its lightbox.
 *
 * No DOM test layer exists here: render the real row to static markup and let
 * the DisclosureRow stub expose the collapsed body it would mount on expand.
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => {
  const Empty = () => null
  return {
    DisclosureRow: (props: { children?: unknown }) => props.children ?? null,
    IconApiOutlineRegular: Empty,
    IconBrowseOutlineRegular: Empty,
    IconEditOutlineRegular: Empty,
    IconSearchOutlineRegular: Empty,
    IconSparkleRegular: Empty,
    StateDot: Empty,
    ReadBlock: Empty,
    IconCloseOutlineRegular: Empty,
    fileSizeText: (bytes: number) => `${String(bytes)} bytes`,
  }
})

import ReadRow from '../../src/web/client/rows/ReadRow.tsx'

const ATTACHMENT = {
  attachmentId: 'sha256:read-subcall-image',
  mediaType: 'image/png',
  bytes: 47410,
  width: 1256,
  height: 696,
  name: 'sample.png',
}

const PATH = 'shots/sample.png'

/** A settled `read` result shaped like the session's PTC dispatch block. */
function settled(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'tool-result',
    callId: 'call_parent:ptc:1',
    parentCallId: 'call_parent',
    name: 'read',
    call: { name: 'read', argsRaw: JSON.stringify({ path: PATH }) },
    args: { path: PATH },
    content: [
      {
        type: 'text',
        text: `<path>${PATH}</path>\n<type>image</type>\n<content>\nimage/png image, 1256x696 px, 47410 bytes\n</content>`,
      },
      { type: 'image', attachment: ATTACHMENT },
    ],
    isError: false,
    meta: null,
    ...overrides,
  }
}

/** Render the real row with the minimal props the image branch reads. */
function renderRead(block: Record<string, unknown>): string {
  const loadImage = Object.assign(async () => 'blob:sample-image', { peek: () => 'blob:sample-image' })
  return renderToStaticMarkup(createElement(ReadRow as never, {
    t: (key: string) => key,
    toolName: 'read',
    block,
    cwd: 'D:/work',
    openFile: () => undefined,
    loadImage,
  } as never))
}

describe('read row — PTC dispatch image subcall', () => {
  it('renders the image card for a settled read child with an image result', () => {
    const html = renderRead(settled())
    expect(html).toContain('twc-imgFrame')
    expect(html).toContain('blob:sample-image')
    expect(html).toContain('image.open')
  })

  it('keeps a text-only read child on the generic card', () => {
    const html = renderRead(settled({
      content: [{ type: 'text', text: 'plain text read inside run_code' }],
    }))
    expect(html).not.toContain('twc-imgFrame')
    expect(html).toContain('plain text read inside run_code')
  })

  it('still renders the image card for a root read', () => {
    const html = renderRead(settled({ callId: 'call_root', parentCallId: undefined }))
    expect(html).toContain('twc-imgFrame')
    expect(html).toContain('blob:sample-image')
  })
})
