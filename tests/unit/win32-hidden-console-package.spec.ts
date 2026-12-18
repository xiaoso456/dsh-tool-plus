import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  PACKAGE_DIR_NAME,
  PACKAGE_NAME,
  PLATFORMS,
  addonRelativePath,
  packageManifest,
  readCargoVersion,
} from '../../scripts/build-win32-hidden-console-packages.mjs'

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))
const rootManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
  optionalDependencies?: Record<string, string>
}
const helperVersion = readCargoVersion()

describe('win32-hidden-console package contract', () => {
  it('根包把 Windows 隐藏控制台 helper 声明为版本一致的可选依赖', () => {
    expect(helperVersion).toMatch(/^\d+\.\d+\.\d+$/)
    expect(rootManifest.optionalDependencies?.[PACKAGE_NAME]).toBe(helperVersion)
  })

  it('一个 Windows-only 包同时覆盖 x64 与 arm64', () => {
    const manifest = packageManifest(helperVersion)
    expect(manifest.name).toBe(PACKAGE_NAME)
    expect(manifest.os).toEqual(['win32'])
    expect(manifest.main).toBe('./index.cjs')
    expect(manifest.files).toEqual(expect.arrayContaining(['index.cjs', 'bin', 'README.md']))
    expect(PLATFORMS.map((p) => `${p.platform}-${p.arch}`).sort()).toEqual(['win32-arm64', 'win32-x64'])
    expect(PLATFORMS.map((p) => p.rustTarget).sort()).toEqual([
      'aarch64-pc-windows-msvc',
      'x86_64-pc-windows-msvc',
    ])
    expect(addonRelativePath('win32', 'x64')).toBe('bin/win32-x64/hidden-console.node')
    expect(addonRelativePath('win32', 'arm64')).toBe('bin/win32-arm64/hidden-console.node')
  })

  it('缺架构默认拒绝打包，补齐后生成完整单包布局', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'win32-hidden-console-pack-spec-'))
    const binariesDir = path.join(tmp, 'binaries')
    const outDir = path.join(tmp, 'out')
    try {
      fs.mkdirSync(path.join(binariesDir, 'win32-x64'), { recursive: true })
      fs.writeFileSync(path.join(binariesDir, 'win32-x64', 'hidden-console.node'), 'fake-x64')
      expect(() =>
        execFileSync(process.execPath, [
          'scripts/build-win32-hidden-console-packages.mjs',
          '--binaries-dir', binariesDir,
          '--out-dir', outDir,
          '--version', '0.1.0',
        ], { cwd: REPO_ROOT, stdio: 'pipe' }),
      ).toThrow()

      fs.mkdirSync(path.join(binariesDir, 'win32-arm64'), { recursive: true })
      fs.writeFileSync(path.join(binariesDir, 'win32-arm64', 'hidden-console.node'), 'fake-arm64')
      execFileSync(process.execPath, [
        'scripts/build-win32-hidden-console-packages.mjs',
        '--binaries-dir', binariesDir,
        '--out-dir', outDir,
        '--version', '0.1.0',
      ], { cwd: REPO_ROOT, stdio: 'pipe' })

      const pkgDir = path.join(outDir, PACKAGE_DIR_NAME)
      const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
      expect(manifest.name).toBe(PACKAGE_NAME)
      expect(manifest.version).toBe('0.1.0')
      expect(manifest.os).toEqual(['win32'])
      expect(manifest.main).toBe('./index.cjs')
      expect(manifest.exports).toEqual({ '.': './index.cjs', './package.json': './package.json' })
      expect(fs.readFileSync(path.join(pkgDir, 'index.cjs'), 'utf8')).toContain('hidden-console.node')
      expect(fs.existsSync(path.join(pkgDir, 'README.md'))).toBe(true)
      expect(fs.readFileSync(path.join(pkgDir, 'bin', 'win32-x64', 'hidden-console.node'), 'utf8')).toBe('fake-x64')
      expect(fs.readFileSync(path.join(pkgDir, 'bin', 'win32-arm64', 'hidden-console.node'), 'utf8')).toBe('fake-arm64')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
