/**
 * What almost every tool spec needs: a throwaway directory, a DSH-shaped
 * `exec`, an attachment store that behaves like the host's, and a local HTTP
 * server. Directories and servers clean up after themselves.
 */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterAll } from 'vitest'
import { defaultInitScriptPath, initLogPath } from '../../src/tools/bash/init-script.ts'
import { listen } from './listen.ts'

const directories: string[] = []
const servers: http.Server[] = []

afterAll(async () => {
  for (const dir of directories.splice(0)) {
    // A process a spec cancelled may hold its file open a moment longer.
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    // Written by a shell whose $DSH_HOME was this directory.
    fs.rmSync(initLogPath(defaultInitScriptPath({ DSH_HOME: dir })), { force: true })
  }
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  })))
})

/** A fresh directory, optionally pre-filled with `files`. Removed after the spec. */
export function tempDir(files: Record<string, string | Uint8Array> = {}): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tool-plus-spec-')))
  directories.push(dir)
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }
  return dir
}

/** The slice of DSH's tool `exec` the adapters read. Reuse one to stay in the same conversation. */
export function execFor(cwd: string, signal?: AbortSignal): any {
  const config = { provider: 'test', model: 'test-model' }
  return {
    agent: { session: { header: { cwd }, requestHeader: () => ({ config }) }, options: config },
    signal,
  }
}

/** 1x1 PNG. */
export const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000148afa4710000000049454e44ae426082',
  'hex',
)

/** Image type by magic bytes, the authority the host uses too. */
export function detectImageType(data: Uint8Array): string {
  const head = Buffer.from(data.subarray(0, 12))
  if (head.subarray(0, 4).toString('hex') === '89504e47') return 'image/png'
  if (head.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (head.toString('latin1').startsWith('GIF8')) return 'image/gif'
  if (head.toString('latin1').startsWith('RIFF') && head.toString('latin1', 8) === 'WEBP') return 'image/webp'
  return 'unknown'
}

export interface SavedImage {
  data: Uint8Array
  mediaType: string
  name?: string
}

/** A plugin `ctx` whose attachment store records commits and whose model accepts images, or not. */
export function imageContext(options: { vision?: boolean; attachments?: boolean } = {}): { ctx: any; saved: SavedImage[] } {
  const { vision = true, attachments = true } = options
  const saved: SavedImage[] = []
  const services: Record<string, unknown> = {
    llm: { resolveModelInfo: async () => ({ inputModalities: vision ? ['text', 'image'] : ['text'] }) },
  }
  if (attachments) {
    services.attachments = {
      imageLimits: {
        maxImageBytes: 20 * 1024 * 1024,
        maxMessageImageBytes: 200 * 1024 * 1024,
        maxImagePixels: 64_000_000,
        maxImageDimension: 8192,
        mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      },
      saveImage: async (input: SavedImage) => {
        if (detectImageType(input.data) !== input.mediaType) {
          throw Object.assign(new Error(`declared ${input.mediaType}, bytes are different`), { code: 'IMAGE_TYPE_MISMATCH' })
        }
        saved.push(input)
        return {
          attachmentId: `sha256:${crypto.createHash('sha256').update(input.data).digest('hex')}`,
          mediaType: input.mediaType,
          bytes: input.data.byteLength,
          width: 200,
          height: 200,
        }
      },
    }
  }
  return { ctx: { get: (key: string) => services[key], emit: () => undefined }, saved }
}

/** Serve `handler` on a free loopback port and return its origin. Closed after the spec. */
export async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler)
  servers.push(server)
  return `http://127.0.0.1:${await listen(server)}`
}
