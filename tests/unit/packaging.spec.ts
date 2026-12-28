/**
 * The package as published: what the manifest promises exists, the bundles load
 * in their real environments, and nothing depends on a package a user will not
 * have. Needs `pnpm build`; the checks on build output skip without one.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { builtinModules } from 'node:module'
import * as path from 'node:path'
import * as vm from 'node:vm'
import * as cordis from '@deepseek-ai/cordis'
import ts from 'typescript'
import { readCargoVersion } from '../../scripts/build-win32-hidden-console-packages.mjs'
import { tempDir } from '../support/tool-fixtures.ts'

const ROOT = path.join(import.meta.dirname, '..', '..')
const inRoot = (...parts: string[]) => path.join(ROOT, ...parts)
const manifest = JSON.parse(fs.readFileSync(inRoot('package.json'), 'utf8'))
const built = fs.existsSync(inRoot('lib', 'index.mjs'))
const nodeBundles = built ? fs.readdirSync(inRoot('lib')).filter(name => name.endsWith('.mjs')).map(name => inRoot('lib', name)) : []

describe.skipIf(!built)('built package', () => {
  it('ships every file the manifest names', () => {
    const named = [manifest.main, manifest.types, manifest.icon, ...manifest.files, ...manifest.dsh.bundle.patch,
      ...Object.values<any>(manifest.exports).flatMap(target => typeof target === 'string' ? target : Object.values<string>(target))]
    const missing = named.filter(file => !(file.includes('*') ? fs.globSync(file, { cwd: ROOT }).length > 0 : fs.existsSync(inRoot(file))))
    expect(missing).toEqual([])
  })

  it('ships type declarations whose own references resolve', () => {
    const pending = [inRoot('lib/types/index.d.ts'), inRoot('lib/types/client/index.d.ts')]
    const seen = new Set<string>()
    const dangling: string[] = []
    for (const file of pending) {
      if (seen.has(file)) continue
      seen.add(file)
      for (const [, target] of fs.readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*["'](\.[^"']+)\.ts["']/g)) {
        const declaration = path.resolve(path.dirname(file), `${target}.d.ts`)
        if (fs.existsSync(declaration)) pending.push(declaration)
        else dangling.push(`${path.relative(ROOT, file)} -> ${target}`)
      }
    }
    expect(dangling).toEqual([])
    expect(seen.size).toBeGreaterThan(2)
  })

  // Parsed rather than searched: the bundles carry scripts and Bun code inside strings and comments.
  const imported = new Set<string>()
  const bunMembers = new Set<string>()
  for (const file of nodeBundles) {
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node)) imported.add((node.moduleSpecifier as ts.StringLiteral).text)
      if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'Bun') bunMembers.add(node.name.text)
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true))
  }

  it('imports only declared packages, and stays small', () => {
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies, ...manifest.optionalPeerDependencies })
    const known = (id: string) => /^(node:|\.)/.test(id) || builtinModules.includes(id) || declared.some(name => id === name || id.startsWith(`${name}/`))
    expect([...imported].filter(id => !known(id))).toEqual([])
    expect(imported.size).toBeGreaterThan(10)
    for (const file of [...nodeBundles, inRoot('lib', 'client.js')]) expect(fs.statSync(file).size, file).toBeLessThan(3_000_000)
  })

  it('has a stand-in for every member of the Bun global it uses', () => {
    // Only reached inside OMP's own single-file binary or its test runner.
    const upstreamOnly = ['isMainThread', 'main', 'spawnSync', 'zstdDecompressSync']
    const missing = [...bunMembers].filter(member => (globalThis as any).Bun[member] === undefined)
    expect(missing.sort()).toEqual(upstreamOnly)
    expect(bunMembers.size).toBeGreaterThan(10)
  })

  it('has a client half the web loader can run, which registers its cards and settings page', () => {
    const modules: Record<string, any> = {
      'react': { Component: class {}, Fragment: Symbol('Fragment'), createContext: () => ({}), useState: () => [], useEffect: () => {} },
      'react/jsx-runtime': { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') },
      'react-dom': { createPortal: () => null },
      '@deepseek-ai/cordis': cordis,
      '@deepseek-ai/dsh-client-ui-primitives': new Proxy({}, { get: () => () => null }),
      '@deepseek-ai/dsh-client-connection/client': { RpcId: (id: unknown) => id },
    }
    const loaded: Array<{ id: string; factory: (require: (id: string) => unknown) => any }> = []
    const document = { createElement: () => ({ dataset: {} }), querySelector: () => null, head: { appendChild: () => {} } }
    const window = { document, __ModuleLoader__: { load: (entry: typeof loaded[number]) => loaded.push(entry) } }
    vm.runInNewContext(fs.readFileSync(inRoot('lib', 'client.js'), 'utf8'), { window, document, console, URL, setTimeout })
    expect(loaded.map(entry => entry.id)).toEqual([manifest.name])

    const client = loaded[0]!.factory(id => {
      if (!(id in modules)) throw new Error(`the web loader has no module "${id}"`)
      return modules[id]
    })
    const registered: any[] = []
    const form = { getSnapshot: () => ({ status: 'ready', value: {} }), subscribe: () => () => {} }
    const page: Record<PropertyKey, unknown> = {
      effect: (run: () => unknown) => run(),
      locale: { register: () => () => {}, bind: () => (key: string) => key },
      configForms: { get: () => form, whileServed: (names: string[], run: (served: Set<string>) => unknown) => run(new Set(names)) },
      slots: {
        inject: (_key: string, run: () => unknown) => { run(); return () => {} },
        register: (options: unknown, component: unknown) => { registered.push({ ...options as object, component }); return () => {} },
        entries: () => [],
        entriesOfSlot: () => registered.map(({ component, ...options }) => ({ options, component })),
      },
    }
    page[cordis.Context.root] = page
    client.apply(page)
    expect([...client.inject].sort()).toEqual(['configForms', 'locale', 'slots'])
    expect(registered.filter(entry => entry.name === 'tool.call.toolview')).toHaveLength(8)
    expect(registered.filter(entry => entry.name === 'settings.section')).toHaveLength(1)
    // The plugin page finds a bundle's settings by package name.
    expect(registered.filter(entry => entry.name === 'plugins.bundle.config').map(entry => entry.key)).toEqual([manifest.name])
  })
})

describe('helper packages with native binaries', () => {
  it('the hidden-console version matches the crate', () => {
    expect(manifest.optionalDependencies['@xiaoso/win32-hidden-console']).toBe(readCargoVersion())
  })

  it.each([
    ['build-win32-hidden-console-packages.mjs', 'win32-hidden-console', 'hidden-console.node', ['win32-arm64', 'win32-x64']],
    ['build-dsh-cmds-packages.mjs', 'dsh-tool-plus-cmds', 'dsh-cmds', ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']],
  ])('%s refuses to pack without every platform', (script, directory, binary, platforms) => {
    const name = (platform: string) => binary === 'dsh-cmds' && platform.startsWith('win32') ? 'dsh-cmds.exe' : binary
    const pack = (present: string[]) => {
      const input = tempDir(Object.fromEntries(present.map(platform => [`${platform}/${name(platform)}`, platform])))
      const output = tempDir()
      execFileSync(process.execPath, [inRoot('scripts', script), '--binaries-dir', input, '--out-dir', output, '--version', '0.1.0'], { cwd: ROOT, stdio: 'pipe' })
      return path.join(output, directory)
    }
    expect(() => pack(platforms.slice(1))).toThrow(new RegExp(platforms[0]!))
    const packed = pack(platforms)
    for (const platform of platforms) expect(fs.readFileSync(path.join(packed, 'bin', platform, name(platform)), 'utf8')).toBe(platform)
    expect(JSON.parse(fs.readFileSync(path.join(packed, 'package.json'), 'utf8')).version).toBe('0.1.0')
  })
})
