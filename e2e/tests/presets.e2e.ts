/**
 * 设置页的两组预设，断言落在后果上：会话里到底是谁的工具、profile 里留下了什么。
 *
 * 「写作助手」是启动接线写进测试 profile 的一份用户预设：命令工具改了行名，文件工具嵌在 group 里。
 * 处理陈旧预设的那条要 `E2E_SEED_STALE=1`（启动接线据此造出四种状态），默认不注册：
 * 没有陈旧数据时它没有前提，有陈旧数据时别的用例又没有干净的起点。
 *
 * @module e2e/tests/presets
 */

import { test } from '@e2e-dev/web'
import { expect, type Screen } from 'e2e'
import { zh } from '../../src/client/locales.ts'
import {
  closeSettings, expectNoPageErrors, newSession, openReady, openSettings, sendPrompt, TOOL_PLUS_PRESET, waitForMainTurnRequest, waitForTurnEnd,
} from './support/dsh-web'

const WRITER = '写作助手'
const BUILT_IN = [zh.presetNameStandard, zh.presetNamePtc, zh.presetNameMinimal, zh.presetNameCreator]

async function openPresets(screen: Screen): Promise<void> {
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await expect(screen.getByText(TOOL_PLUS_PRESET, { exact: true }).last()).toBeVisible()
}

const switchOf = (screen: Screen, name: string) => screen.getByRole('checkbox', zh.presetSwitchLabel.replace('{name}', name))

if (process.env.E2E_SEED_STALE !== '1') test('打开开关后，别的预设用的就是本插件的工具；关掉就还回去', async ({ app, screen, browser }) => {
  const { mockUrl } = await openReady(app, screen, browser)

  /** 用某个预设开新会话发一句，取模型看到的 bash 工具定义。 */
  const bashIn = async (preset: string, stage: string): Promise<unknown> => {
    await newSession(screen)
    const current = screen.getByRole('button', preset === WRITER ? TOOL_PLUS_PRESET : WRITER)
    if (await current.count() > 0) {
      await current.first().tap()
      await screen.getByRole('menuitem').filter({ hasText: preset }).first().tap()
    }
    await expect(screen.getByRole('button', preset)).toBeVisible()
    // 标记不在场景里，只会收到一句兜底回复：要看的只是请求本身。
    const marker = `E2E-PRESET-${stage}-${String(Date.now())}`
    await sendPrompt(screen, marker)
    const { body } = await waitForMainTurnRequest(mockUrl, marker)
    await waitForTurnEnd(screen)
    const bash = (body as { tools: { function: { name: string } }[] }).tools.find(tool => tool.function.name === 'bash')
    expect(bash).toBeDefined()
    return bash
  }
  const setSwitch = async (on: boolean): Promise<void> => {
    await openPresets(screen)
    const toggle = switchOf(screen, WRITER)
    if (!await toggle.isVisible()) await screen.getByRole('button', zh.groupOtherPresets).tap()
    // DSH 内置的预设不在这里，免得被改到。
    for (const builtIn of BUILT_IN) await expect(switchOf(screen, builtIn)).toHaveCount(0)
    if (on) await toggle.check()
    else await toggle.uncheck()
    await app.screenshot(on ? 'preset-switched-on' : 'preset-switched-off')
    await screen.getByRole('button', { name: zh.save, exact: true }).tap()
    await expect(screen.getByText(zh.presetSaved, { exact: true })).toBeVisible({ timeout: 15_000 })
    if (on) await expect(toggle).toBeChecked()
    else await expect(toggle).not.toBeChecked()
    await closeSettings(screen)
  }

  const ours = await bashIn(TOOL_PLUS_PRESET, 'ours')
  const official = await bashIn(WRITER, 'before')
  expect(official).not.toEqual(ours)

  await setSwitch(true)
  expect(await bashIn(WRITER, 'on')).toEqual(ours)

  await setSwitch(false)
  expect(await bashIn(WRITER, 'off')).toEqual(official)
  await expectNoPageErrors(browser)
})

if (process.env.E2E_SEED_STALE === '1') test('需要处理的预设自己露出来，每个一个按钮就能弄好', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openPresets(screen)
  const update = screen.getByRole('button', { name: zh.presetUpdate, exact: true })
  const repair = screen.getByRole('button', { name: zh.presetRepair, exact: true })

  // 四种状态各一份，其他预设那一组因为有更新自己展开了。
  await expect(screen.getByText(zh.presetDiffers, { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(screen.getByText(zh.presetPartlyOfficial.replace('{parts}', zh.presetPartShell), { exact: true })).toBeVisible()
  await expect(screen.getByText(zh.presetOriginalUpdated, { exact: true })).toBeVisible()
  await app.screenshot('presets-stale')

  await repair.tap()
  await expect(repair).toBeHidden({ timeout: 15_000 })

  // 从旧版本换来的、没人改过：直接更新，不问。
  await update.last().tap()
  await expect(screen.getByText(zh.presetOriginalUpdated, { exact: true })).toBeHidden({ timeout: 15_000 })
  await expect(switchOf(screen, WRITER)).toBeChecked()

  // 旧版本换过的内置预设：没有别的按钮，关掉就还原，然后不再列出来。
  await expect(screen.getByText(zh.presetBuiltIn, { exact: true })).toBeVisible()
  await switchOf(screen, zh.presetNameStandard).uncheck()
  await screen.getByRole('button', { name: zh.save, exact: true }).tap()
  await expect(switchOf(screen, zh.presetNameStandard)).toHaveCount(0, { timeout: 15_000 })

  // 可能有用户改动的：先看差异，再确认。
  await screen.getByRole('button', { name: zh.presetDiffOpen, exact: true }).first().tap()
  await expect(screen.getByRole('table')).toContainText('tool-plus')
  await app.screenshot('presets-changes')
  await screen.getByRole('table').press('Escape')
  await update.first().tap()
  await expect(screen.getByText(zh.presetUpdateConfirm, { exact: true })).toBeVisible()
  await app.screenshot('presets-confirm')
  await update.first().tap()
  await expect(screen.getByText(zh.presetOk, { exact: true })).toBeVisible({ timeout: 15_000 })
  await expectNoPageErrors(browser)
})
