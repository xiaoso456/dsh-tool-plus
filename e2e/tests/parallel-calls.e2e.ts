/**
 * 一次发出的几个调用：bash 之间同时跑，读文件的等前面的命令。
 *
 * 单元测试走的是同一套调度，但只有真宿主才带着它自己的执行包装（落盘检查点、超时），也只有这里有 PTC 程序。
 * 两条命令各放一个标记、等对方的标记，所以只有真的同时在跑才会都说 MET；中间那个 read 读的文件由第一条最后写出来。
 *
 * @module e2e/tests/parallel-calls
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import { allModelRequests, expectNoPageErrors, openReady, sendPrompt, toolTextOf } from './support/dsh-web'

const STANDARD_PRESET = 'Tool Plus 标准增强版'

for (const { preset, prompt, final } of [
  { preset: STANDARD_PRESET, prompt: 'E2E-TOGETHER', final: 'MOCK_E2E_TOGETHER_FINAL' },
  { preset: 'Tool Plus PTC 增强版', prompt: 'E2E-PTCTOGETHER', final: 'MOCK_E2E_PTCTOGETHER_FINAL' },
]) {
  test(`${preset}：命令同时跑，读取等前面的命令`, { tags: ['smoke'] }, async ({ app, screen, browser }) => {
    const { mockUrl } = await openReady(app, screen, browser)
    if (preset !== STANDARD_PRESET) {
      await screen.getByRole('button', STANDARD_PRESET).click()
      await screen.getByRole('menuitem').filter({ hasText: preset }).first().click()
      await expect(screen.getByRole('button', preset)).toBeVisible()
    }
    await sendPrompt(screen, `${prompt} ${String(Date.now())} 端到端验收：同时发几个调用。`)
    await expect(screen.getByText(final)).toBeVisible({ timeout: 60_000 })
    const told = (await allModelRequests(mockUrl)).map(toolTextOf).join('\n')
    for (const mark of ['MOCK_ONE_MET', 'MOCK_TWO_MET', 'MOCK_MADE_LATE']) expect(told).toContain(mark)
    await expectNoPageErrors(browser)
  })
}
