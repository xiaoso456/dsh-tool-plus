/**
 * 命令面板：选「系统」并保存后，这条命令真的换成系统版，恢复默认又换回来。
 *
 * 换没换看试跑的输出，不只看界面上的标签：内置的 grep 和系统的 grep 报的版本不一样。
 *
 * @module e2e/tests/command-panel
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import { zh } from '../../src/client/locales.ts'
import { expectNoPageErrors, openReady, openSettings } from './support/dsh-web'

test('命令换成系统版要保存才生效，恢复默认能换回来', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabBash, exact: true }).tap()
  await screen.getByRole('tab', { name: zh.cmdSubtabCommands, exact: true }).tap()
  await screen.getByRole('button', { name: zh.cmdOpenPanel, exact: true }).tap()

  const panel = screen.getByRole('dialog', zh.cmdPanelTitle)
  const button = (name: string) => panel.getByRole('button', { name, exact: true })
  const row = panel.getByRole('option', { name: /^grep/ })
  await panel.getByRole('textbox', zh.cmdSearch).fill('grep')
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.tap()

  await expect(panel).toContainText(zh.cmdTwinOff)
  await expect(button(zh.cmdSave)).toBeHidden()
  await button(zh.cmdDbgRun).tap()
  await expect(panel).toContainText('pi-uu-grep', { timeout: 20_000 })
  await app.screenshot('command-panel')

  // 整句命令：管道写在命令行里，对比时只把 grep 换成系统那个。
  await panel.getByRole('textbox', zh.cmdDbgLine).fill("printf 'ok\\nerror: x\\n' | grep -n error")
  await button(zh.cmdDbgCompare).tap()
  await expect(panel).toContainText(zh.cmdDbgMatch, { timeout: 20_000 })
  await expect(panel).toContainText('2:error: x')
  await app.screenshot('command-panel-compare')
  await button('--version').tap()
  await expect(panel).toContainText('pi-uu-grep', { timeout: 20_000 })

  await panel.getByRole('radio', { name: zh.cmdModeSystem, exact: true }).check()
  await expect(panel).toContainText(zh.cmdTwinNext)
  await button(zh.cmdSave).tap()
  await expect(row).toContainText(zh.cmdRowSystem, { timeout: 30_000 })
  await expect(button(zh.cmdSave)).toBeHidden()
  await button(zh.cmdDbgRun).tap()
  await expect(panel).toContainText('GNU grep', { timeout: 20_000 })
  await app.screenshot('command-panel-system')

  await button(zh.cmdReset).tap()
  await expect(panel).toContainText(zh.cmdTwinOff, { timeout: 30_000 })
  await button(zh.cmdDbgRun).tap()
  await expect(panel).toContainText('pi-uu-grep', { timeout: 20_000 })
  await expectNoPageErrors(browser)
})
