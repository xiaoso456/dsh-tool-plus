/**
 * DSH Bun compatibility type declarations (runtime provided by
 * src/tools/shared/bun-shim.ts, installed at plugin apply).
 *
 * Types mirror the Bun surface OMP tool code (copied verbatim) actually uses.
 * Changes recorded in step.md ("Bun 兼容").
 */

declare global {
  /** Bun's timer handle type (Node setTimeout return — compatible with clearTimeout). */
  type Timer = ReturnType<typeof setTimeout>

  interface Uint8Array {
    /** Bun extension (patched by bun-shim). */
    toBase64(): string
  }

  namespace Bun {
    interface BunFile {
      readonly path: string
      readonly size: number
      readonly name: string
      exists(): Promise<boolean>
      text(): Promise<string>
      json(): Promise<unknown>
      arrayBuffer(): Promise<ArrayBuffer>
      bytes(): Promise<Uint8Array>
      writer(): Bun.FileSink
      stream(): ReadableStream<Uint8Array>
      stat(): Promise<{ mtimeMs: number; size: number; isFile(): boolean; isDirectory(): boolean }>
      unlink(): Promise<void>
      write(content: string | Uint8Array | Blob | ArrayBuffer): Promise<void>
      slice(start?: number, end?: number): BunFile
    }

    interface FileSink {
      write(chunk: string | Uint8Array): void
      flush(): void
      end(): void
      close(): void
    }

    /** Bun's stream read result; widened to Node's `{done, value?}` shape so
     *  both runtimes' readers satisfy it. */
    type ReadableStreamDefaultReadResult<T> = { done: boolean; value?: T }

    const file: (path: string) => BunFile
    const write: (path: string, data: string | Uint8Array | Blob | ArrayBuffer) => Promise<void>
    const env: NodeJS.ProcessEnv
    /** PATH/PATHEXT lookup; `options.PATH`/`cwd` per Bun, `null` when absent. */
    const which: (command: string, options?: { PATH?: string; cwd?: string }) => string | null
    const sleep: (ms: number) => Promise<void>
    /** Subprocess handle — only the fields verbatim OMP code reads (bun-shim.ts::bunSpawn). */
    interface Subprocess {
      readonly pid: number | undefined
      readonly stdout: ReadableStream<Uint8Array> | null
      readonly stderr: ReadableStream<Uint8Array> | null
      readonly exited: Promise<number>
      kill(signal?: string): boolean
    }
    function spawn(
      argv: readonly string[],
      options?: {
        cwd?: string
        env?: Record<string, string | undefined>
        stdout?: 'pipe'
        stderr?: 'pipe'
        windowsHide?: boolean
      },
    ): Subprocess

    const hash: {
      (input: string | ArrayBuffer | Uint8Array, seed?: number | bigint): number
      crc32(input: string | ArrayBufferView | ArrayBuffer, seed?: number): number
    }
    const randomUUIDv7: () => string
    const stringWidth: (s: string) => number
    interface BunImage {
      metadata(): Promise<{ width: number; height: number; format?: string; hasAlpha?: boolean }>
      resize(width: number, height: number): BunImage
      png(): BunImage
      jpeg(opts?: { quality?: number }): BunImage
      webp(opts?: { quality?: number }): BunImage
      bytes(): Promise<Uint8Array>
    }

    const Image: new (bytes: Uint8Array | ArrayBuffer) => BunImage
    const CryptoHasher: new (algorithm: string) => {
      update(data: string | Uint8Array): {
        digest(): Uint8Array
        digest(encoding: 'buffer'): Buffer
        digest(encoding: 'hex' | 'base64' | string): string
      }
      digest(): Uint8Array
      digest(encoding: 'buffer'): Buffer
      digest(encoding: 'hex' | 'base64' | string): string
    }
    const JSON5: { parse(s: string): unknown }
  }

  const Bun: typeof Bun
}

// Text imports (`*.md`/`*.lark`) ambient declarations live in
// ./text-imports.d.ts (non-module file so the wildcards resolve).

export {}
