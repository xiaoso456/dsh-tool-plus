/**
 * What the tools need on top of `@oh-my-pi/pi-utils/ar`: whole-archive reads
 * and rewrites, and synchronous access to members of a ZIP-based document.
 * Browsing goes to the package directly and stays lazy.
 */
import {
  type ArchiveFormat,
  type ArchiveMemberContent,
  ArchiveError,
  encodeArchive,
  isWritableArchiveFormat,
  readArchiveEntries as readEntries,
} from '@oh-my-pi/pi-utils/ar'

const UTF8_DECODER = new TextDecoder()

/** A fully materialized archive as `path → bytes`. */
export type Unzipped = Record<string, Uint8Array>

/**
 * Every member of the archive at `path`, for a whole-archive rewrite.
 *
 * The container is loaded whole first: the package's file source re-reads the
 * file once per member, which made rewriting a 36 KB / 300-member zip 14 times
 * slower (13.6 ms → 190.3 ms).
 */
export async function readArchiveEntries(path: string, format: ArchiveFormat): Promise<Map<string, ArchiveMemberContent>> {
  return await readEntries({ bytes: await Bun.file(path).bytes(), format })
}

/**
 * Encode `entries` as one archive; the caller lands the bytes. Formats that can
 * only be read (`rar`, `7z`, `iso`, …) are refused instead of being written as
 * some other container.
 */
export async function packArchive(
  format: ArchiveFormat,
  entries: Iterable<readonly [string, ArchiveMemberContent]>,
): Promise<Uint8Array> {
  if (!isWritableArchiveFormat(format)) throw new ArchiveError(`Archive format '${format}' is read-only`)
  return await encodeArchive(format, entries)
}

/** Decode an in-memory ZIP; the document converters look members up by path. */
export async function unzip(bytes: Uint8Array): Promise<Unzipped> {
  return Object.fromEntries(await readEntries({ bytes, format: 'zip' }))
}

/** Read one materialized member as UTF-8 text, or `undefined` when absent. */
export function unzipText(entries: Unzipped, entryPath: string): string | undefined {
  const data = entries[entryPath]
  return data ? UTF8_DECODER.decode(data) : undefined
}
