import { defineConfig } from 'tsdown'
import { fileURLToPath } from 'node:url'

const SHIM = (p: string): string => fileURLToPath(new URL(`./${p}`, import.meta.url))

/**
 * Browser-bundle externals the web module loader can answer from its frozen
 * table: the platform seed plus this package's injected client deps. The card
 * imports only React (value) plus slot/scope types (erased), so everything
 * else is inlined.
 */
const CLIENT_EXTERNALS = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-web-react',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-attachment',
  '@deepseek-ai/dsh-client-schema-form',
  '@deepseek-ai/dsh-client-connection',
  '@deepseek-ai/dsh-client-connection/client',
  '@deepseek-ai/dsh-client-locale',
  '@deepseek-ai/dsh-client-ui-settings',
]

const PLUGIN_ID = '@xiaoso/dsh-tool-plus'

export default defineConfig([
  {
    // Node half: the tool runtime. Workspace and npm dependencies stay
    // external — the Loader resolves `@deepseek-ai/dsh-*` and
    // `@oh-my-pi/pi-natives` through node_modules (workspace links / profile
    // install), so only this package's own sources are bundled.
    entry: {
      index: 'src/index.ts',
      // Mounted by our presets in the agent plane, one module per row.
      compaction: 'src/compaction/dsh/engine.ts',
      'tool-result-pruner': 'src/compaction/dsh/pruner.ts',
    },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    // Clean the outDir before each build: chunk hashes change between builds
    // (models-*.mjs etc.), and stale chunks were accumulating in lib/ — the
    // published tarball grew to 86 MiB (beta.4) and exceeded the npmmirror
    // 80 MiB sync cap. 2026-08-29.
    clean: true,
    // OMP/bundled packages read `Bun.env` at module top-level, so the shim
    // must be installed before ANY module body in this chunk graph runs.
    outputOptions: {
      banner: `import { installBunShim as __installBunShim } from './bun-shim.mjs'; __installBunShim();`,
    },
    define: {
      // Bun has import.meta.dir; Node 22 only has import.meta.dirname.
      'import.meta.dir': 'import.meta.dirname',
    },
    // OMP imports prompt/lark/html files as text (`with { type: "text" }`).
    loader: {
      '.md': 'text',
      '.lark': 'text',
      '.html': 'text',
    },
    // Redirect Bun-only modules to Node shims so the OMP tool code bundled
    // into the Node half runs unchanged under Node (absolute paths — rolldown
    // resolves alias replacements against the importer, not the cwd).
    alias: {
      'bun:sqlite': SHIM('src/tools/shared/bun-sqlite-shim.ts'),
      'bun': SHIM('src/tools/shared/bun-named-shim.ts'),
      'bun:ffi': SHIM('src/tools/shared/bun-ffi-shim.ts'),
    },
    deps: {
      // @deepseek-ai/* resolve through node_modules (workspace links / profile
      // install). @oh-my-pi/* packages (including pi-natives JS loader which
      // uses Bun's `import.meta.dir`) MUST be bundled so `define` rewrites
      // `import.meta.dir` → `import.meta.dirname` for Node, while the `.node`
      // binary itself is still loaded at runtime from `@oh-my-pi/pi-natives-*`.
      neverBundle: [/^@deepseek-ai\//, /^sharp$/, /^puppeteer-core$/, /^trash$/],
      alwaysBundle: [/^@oh-my-pi\//],
    },
    // Compaction takes two modules of pi-agent-core. Loading them for their side
    // effects would pull in every model provider OMP knows (6 MB); only the shared
    // utilities and the native loader rely on being run.
    treeshake: {
      moduleSideEffects: id => !/@oh-my-pi/.test(id) || /pi-utils|pi-natives/.test(id),
    },
  },
  {
    // Standalone Bun-shim entry (no banner): the main bundle imports this via
    // its banner to install the Bun global before any module body runs.
    entry: { 'bun-shim': 'src/tools/shared/bun-shim.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    deps: {
      // json5 is CJS; keep it external so Node's ESM default-interop applies.
      // sharp stays external too — the Bun.Image shim resolves it at runtime
      // from the host DSH tree (never bundled, never installed by this package).
      neverBundle: [/^json5/, /^sharp$/],
    },
  },
  {
    // rmSafe CLI entry: the injected bash `rm()` function calls this with the
    // original arguments. Standalone (no banner, no Bun shim) — it only needs
    // node builtins plus the `trash` package, which stays external and is
    // resolved from the install tree at runtime.
    entry: { 'trash-cli': 'src/tools/bash/trash-cli-main.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    deps: {
      neverBundle: [/^trash$/],
    },
  },
  {
    // One SQLite operation, run outside the host (src/tools/omp/tools/sqlite-client.ts).
    // Standalone like the one above: node builtins only.
    entry: { 'sqlite-main': 'src/tools/omp/tools/sqlite-main.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
  },
  {
    // Browser half: the settings card, emitted as the closure-factory bundle
    // the module loader expects (`window.__ModuleLoader__.load({id, factory})`).
    // It lands next to the node half as exactly lib/client.js.
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    dts: false,
    clean: true,
    deps: {
      neverBundle: CLIENT_EXTERNALS,
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PLUGIN_ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
