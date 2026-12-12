import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

const SHIM = (p: string): string => fileURLToPath(new URL(`./${p}`, import.meta.url))

/**
 * Unit + keyless composition-boot tests. All @deepseek-ai/* imports resolve
 * through the installed npm packages (exports → lib), so no tsconfig paths
 * plugin is needed.
 */
export default defineConfig({
  resolve: {
    // Mirror tsdown's Bun→Node shim aliases for the test runner.
    alias: {
      'bun': SHIM('src/tools/shared/bun-named-shim.ts'),
      'bun:ffi': SHIM('src/tools/shared/bun-ffi-shim.ts'),
      'bun:sqlite': SHIM('src/tools/shared/bun-sqlite-shim.ts'),
      // OMP tests import { describe, expect, it } from "bun:test" (verbatim
      // copies); map them onto vitest so the originals run unmodified.
      'bun:test': SHIM('tests/bun-test-shim.ts'),
      'node:fs/promises': SHIM('src/tools/shared/fs-promises-shim.ts'),
      '@oh-my-pi/hashline': SHIM('src/tools/hashline/native/index.ts'),
      // Same vendored pi-natives the build bundles (subpaths first).
      '@oh-my-pi/pi-natives/path': SHIM('src/vendor/pi-natives/path.js'),
      '@oh-my-pi/pi-natives/desktop': SHIM('src/vendor/pi-natives/desktop.js'),
      '@oh-my-pi/pi-natives': SHIM('src/vendor/pi-natives/index.js'),
    },
  },
  plugins: [
    {
      name: 'text-imports',
      transform(code, id) {
        if (id.endsWith('.md') || id.endsWith('.lark') || id.endsWith('.html')) {
          return { code: `export default ${JSON.stringify(code)}` }
        }
      },
    },
  ],
  define: {
    // Bun/vitest: pi-ai reads import.meta.dir at module load (Node supports
    // it natively; vite rewrites import.meta in transformed modules).
    'import.meta.dir': JSON.stringify(process.cwd()),
  },
  test: {
    // dsh 0.3.0 的 `@deepseek-ai/dsh-client-ui-slots/src/client/*` 是 TS 源码
    // 入口（包根的 `/client` 产物是要 window 的浏览器 bundle），必须让 vite
    // 处理它，否则 Node 会直接去加载 .ts。
    server: {
      deps: {
        inline: [/@deepseek-ai\/dsh-client-ui-slots/],
      },
    },
    include: [
      'tests/unit/**/*.spec.ts',
      'tests/boot/**/*.spec.ts',
      // 测试支持件（假 LLM 服务、harness）自己的自检。
      'tests/support/**/*.spec.ts',
      // OMP's own hashline test suite (verbatim, run unmodified via bun:test shim).
      'src/tools/hashline/test/*.test.ts',
    ],
    testTimeout: 60_000,
    // OMP tool code (Bun-origin) needs the Bun global before any module
    // imports run (pi-utils reads Bun.env at load time).
    setupFiles: ['tests/vitest-setup.ts'],
  },
})
