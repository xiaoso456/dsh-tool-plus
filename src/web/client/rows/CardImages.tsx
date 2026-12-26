/**
 * The pictures of an image read: a miniature on the closed row, the full-size
 * preview in the body. Either opens the file in the host's side bar; an image
 * with no file behind it (one read from a URL) opens the host's lightbox.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/CardImages
 */

import { useCallback, useEffect, useState, type CSSProperties, type MouseEvent, type KeyboardEvent } from 'react'
import { ImageLightbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { CardTranslate } from '../row-utils.ts'
import { imageFitBox } from './image-card.ts'

/** The host's image loader, plus its synchronous cache peek. */
export interface ImageLoader {
  (attachment: ImageAttachmentRef): Promise<string>
  peek?: ((attachment: ImageAttachmentRef) => string | undefined) | undefined
}

/** One image's resolved state: the URL to draw, or the load that failed. */
interface ImageState {
  url: string | null
  failed: boolean
}

/** The loader's cached URL, or `null`; a broken cache is not a reason to lose the card. */
function peekUrl(loader: ImageLoader | undefined, image: ImageAttachmentRef): string | null {
  try {
    return loader?.peek?.(image) || null
  } catch {
    return null
  }
}

/**
 * Load one image, and again on `retry`.
 *
 * The cache peek only seeds the first frame. It never replaces the load: a
 * cached URL can be stale (a revoked blob), which would leave the picture broken
 * with no way back.
 */
function useCardImage(image: ImageAttachmentRef, loadImage: ImageLoader | undefined): ImageState & { retry: () => void } {
  const [state, setState] = useState<ImageState>(() => ({ url: peekUrl(loadImage, image), failed: false }))
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    // An unchanged result keeps the state object, so a new loader identity cannot loop.
    const settle = (url: string | null): void => {
      if (live) setState(previous => (previous.url === url && previous.failed === (url === null) ? previous : { url, failed: url === null }))
    }
    if (loadImage === undefined) settle(null)
    else void loadImage(image).then(url => { settle(url || null) }, () => { settle(null) })
    return () => { live = false }
  }, [image, loadImage, attempt])
  const retry = useCallback(() => {
    setState({ url: null, failed: false })
    setAttempt(value => value + 1)
  }, [])
  return { ...state, retry }
}

/** Props of {@link CardImage}. */
export interface CardImageProps {
  t: CardTranslate
  image: ImageAttachmentRef
  /** `row` is the closed card's miniature, `single` a lone picture, `tile` one of several. */
  variant: 'row' | 'single' | 'tile'
  loadImage: ImageLoader | undefined
  /** Opens the file this image was read from; absent when there is none. */
  openFile: (() => void) | undefined
}

/**
 * One image as a button: click to open it, or to load it again after a failure.
 * @param props - see {@link CardImageProps}.
 * @returns the picture; a failed miniature draws nothing, as the open card offers the retry.
 */
export function CardImage({ t, image, variant, loadImage, openFile }: CardImageProps) {
  const { url, failed, retry } = useCardImage(image, loadImage)
  const [previewing, setPreviewing] = useState(false)
  const closePreview = useCallback(() => { setPreviewing(false) }, [])
  if (failed && variant === 'row') return null

  const name = image.name ?? t('image.unnamed')
  const label = failed ? t('image.loadFailed') : t(openFile === undefined ? 'image.open' : 'image.openFile', { name })
  const fit = imageFitBox(image)
  const box: CSSProperties | undefined = variant === 'single' ? { width: fit.width, height: fit.height } : undefined
  const activate = (event: MouseEvent): void => {
    // The miniature sits inside the row, which would toggle.
    event.stopPropagation()
    if (failed) retry()
    else if (openFile !== undefined) openFile()
    else if (url !== null) setPreviewing(true)
  }
  return (
    <>
      <button
        type="button"
        className="twc-image"
        data-variant={variant}
        data-failed={failed || undefined}
        style={box}
        title={label}
        aria-label={label}
        onClick={activate}
        onKeyDown={(event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}
      >
        {url !== null
          ? <img src={url} alt={name} style={variant === 'single' ? { objectPosition: fit.objectPosition } : undefined} />
          : variant !== 'row' && (failed ? t('image.loadFailed') : t('image.loading'))}
      </button>
      {previewing && url !== null && (
        <ImageLightbox src={url} alt={name} labels={{ dialog: t('image.dialog'), close: t('image.close') }} onClose={closePreview} />
      )}
    </>
  )
}
