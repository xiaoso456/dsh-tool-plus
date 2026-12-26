/**
 * `read` row: a line-numbered window, a picture, or the generic shell.
 *
 * The window comes from the Host projection (`meta`), whose path is the file
 * the engine really opened. An image settles with its reference in the result's
 * own image block instead; directories, documents and databases have a body of
 * their own shape, which the generic shell shows as the text it is.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/ReadRow
 */

import { useMemo } from 'react'
import { ReadBlock, fileSizeText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { narrowReadCardMeta } from '../../contract.ts'
import { CARD_LOCALE_NS } from '../labels.ts'
import { openablePath } from '../card-paths.ts'
import {
  cardMeta, cardState, cardTitle, isErrorResult, parseCardArgs, readBlockLabels, resultText,
} from '../row-utils.ts'
import { CardBoundary, GenericCard, ToolCardShell } from '../ToolCardShell.tsx'
import { CardImage, type CardImageProps } from './CardImages.tsx'
import { imageCardMaterial, type CardImageMaterial } from './image-card.ts'
import { readCardSummary } from './read-card-facts.ts'

/** Props the slot hands this row, plus its own locale seat. */
type RowProps = ToolCallViewProps & PropsLocale<typeof CARD_LOCALE_NS>

/** What an image read tells the model about the picture it attached. */
const IMAGE_ENVELOPE = /<path>[^\n]*<\/path>\n<type>image<\/type>\n<content>[^]*?<\/content>/g

/**
 * Render a `read` call.
 * @param props - the slot's owner props and this plugin's translate seat.
 * @returns the window card, the image card, or the generic shell.
 */
export default function ReadRow(props: RowProps) {
  const title = cardTitle(props.toolName, props.t, 'title.read')
  return (
    <CardBoundary {...props} title={title}>
      <ReadCard {...props} title={title} />
    </CardBoundary>
  )
}

/** The card itself, inside the boundary. */
function ReadCard(props: RowProps & { title: string }) {
  const { t, block, cwd, home } = props
  const args = parseCardArgs(block)
  const meta = useMemo(() => narrowReadCardMeta(cardMeta(block)), [block])
  const material = useMemo(() => imageCardMaterial(block, cwd, home), [block, cwd, home])
  if (!isErrorResult(block) && material !== null) return <ImageReadCard {...props} args={args} material={material} />
  if (isErrorResult(block) || meta === null) return <GenericCard {...props} args={args} />
  return (
    <ToolCardShell
      {...props}
      args={args}
      state={cardState(block)}
      // The head reports the call verbatim (selector included, so a windowed read
      // is distinguishable from a whole-file one); the link names the real file.
      summary={readCardSummary(args, meta.path, cwd, home)}
      summaryKind="path"
      filePath={meta.path}
      filePathLine={meta.offset}
    >
      <ReadBlock
        lines={meta.lines}
        totalLines={meta.totalLines}
        lang={meta.lang}
        labels={readBlockLabels(t)}
        className="twc-body"
      />
    </ToolCardShell>
  )
}

/**
 * The image body: the pictures, their sizes, and whatever else the result said.
 */
function ImageReadCard(props: RowProps & { title: string; args: Record<string, unknown> | null; material: CardImageMaterial }) {
  const { t, block, material, openFile, loadImage, cwd } = props
  const { images, path } = material
  // The envelope is for the model; the size line already says all it does.
  const text = resultText(block).replace(IMAGE_ENVELOPE, '').trim()
  const target = path === null ? null : openablePath(path, cwd)
  const shared: Pick<CardImageProps, 't' | 'loadImage' | 'openFile'> = {
    t, loadImage, openFile: target === null ? undefined : () => { openFile(target) },
  }
  return (
    <ToolCardShell
      {...props}
      state={cardState(block)}
      summary={material.label}
      summaryKind="path"
      filePath={path}
      thumbnail={<CardImage {...shared} image={images[0]!} variant="row" />}
    >
      <div className="twc-gallery">
        {images.map((image, index) => (
          <CardImage key={`${image.attachmentId}:${index}`} {...shared} image={image} variant={images.length === 1 ? 'single' : 'tile'} />
        ))}
      </div>
      {images.map((image, index) => (
        <p key={index} className="twc-note">
          {image.originalDimensions === undefined
            ? t('image.size', { width: image.width, height: image.height, size: fileSizeText(image.bytes) })
            : t('image.sizeDownscaled', {
              width: image.width, height: image.height, size: fileSizeText(image.bytes),
              originalWidth: image.originalDimensions.width, originalHeight: image.originalDimensions.height,
            })}
        </p>
      ))}
      {text !== '' && <p className="twc-note">{text}</p>}
    </ToolCardShell>
  )
}
