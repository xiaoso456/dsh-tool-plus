/**
 * native/status 的判定。这条状态决定设置页那一行与启动日志，判错会让用户以为引擎坏了，
 * 或者反过来装坏了却显示正常。
 * @module tests
 */
import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { en, zh } from '../../src/client/locales.ts'
import { checkNotice, componentViews, engineView } from '../../src/client/native-status-text.ts'
import { nativeStatusFromFacts, readNativeStatus } from '../../src/tools/shared/native-status.ts'

const installed = { name: '@oh-my-pi/pi-natives-win32-x64', version: '19.6.0', binary: 'C:\\pkgs\\pi_natives.node' }
const healthy = { tag: 'win32-x64', expected: '19.6.0', installed }

describe('native status', () => {
  it('平台包在位且版本一致 → active', () => {
    expect(nativeStatusFromFacts(healthy)).toEqual({
      status: 'active',
      platformTag: 'win32-x64',
      packageName: installed.name,
      version: '19.6.0',
      binary: installed.binary,
    })
  })

  it.each([
    ['平台没有对应的包', { tag: 'linux-s390x', installed: null }, 'platform-unsupported'],
    ['可选依赖没装上', { installed: null }, 'package-missing'],
    ['平台包与主包版本不一致', { expected: '19.7.0' }, 'version-mismatch'],
    ['主包读不到版本', { expected: null }, 'version-mismatch'],
    ['平台包里没有二进制', { installed: { ...installed, binary: null } }, 'binary-missing'],
  ])('%s → %s', (_name, facts, reason) => {
    const status = nativeStatusFromFacts({ ...healthy, ...facts })
    expect(status).toMatchObject({ status: 'fallback', reason })
    // 界面要标成出错，并说明原因。
    for (const locale of [zh, en]) {
      expect(engineView(key => locale[key], status)).toMatchObject({ tone: 'error', problem: expect.stringMatching(/\S/) })
    }
  })

  it('手动检测后说出结果：不需要的组件不算异常', () => {
    const t = (key: keyof typeof zh): string => zh[key]
    const working = { engine: nativeStatusFromFacts(healthy), bundledCommands: { status: 'active', version: '0.1.1' }, hiddenConsole: { status: 'not-needed' } } as const
    expect(checkNotice(t, componentViews(t, working))).toEqual({ text: zh.nativeComponentsAllFine, ok: true })
    const broken = { ...working, bundledCommands: { status: 'failed', reason: 'package-missing' }, hiddenConsole: { status: 'failed', reason: 'not-loaded' } } as const
    expect(checkNotice(t, componentViews(t, broken))).toEqual({ text: expect.stringContaining('2'), ok: false })
  })

  it('本机实际安装可用', () => {
    const status = readNativeStatus()
    expect(status.status).toBe('active')
    expect(status.status === 'active' && existsSync(status.binary)).toBe(true)
  })
})
