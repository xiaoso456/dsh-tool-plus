/**
 * 运行中的 bash 行末尾的两个图标：转后台、停止。
 *
 * 只有真浏览器能看出来的几件事：悬停时和「查看轨迹」一起出现、点一下就生效、转后台之后这一行还能停、
 * PTC 程序里的调用也一样；以及模型那边读到的是不是「用户做的」。
 *
 * @module e2e/tests/call-controls
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import { allModelRequests, expectNoPageErrors, lastToolTextOf, openReady, sendPrompt } from './support/dsh-web'

const PTC_PRESET = 'Tool Plus PTC 增强版'
const STANDARD_PRESET = 'Tool Plus 标准增强版'

for (const { preset, prompt, first, second, final, label } of [
  { preset: STANDARD_PRESET, prompt: 'E2E-CONTROLS', first: '启动开发服务器', second: '跑完整测试', final: 'MOCK_E2E_CONTROLS_FINAL', label: 'controls-standard' },
  { preset: PTC_PRESET, prompt: 'E2E-PTCCONTROLS', first: '程序里的第一条', second: '程序里的第二条', final: 'MOCK_E2E_PTCCONTROLS_FINAL', label: 'controls-ptc' },
]) {
  test(`${preset}：能把正在运行的命令转到后台，也能停掉`, { tags: ['smoke'] }, async ({ app, screen, browser }) => {
    const { mockUrl } = await openReady(app, screen, browser)
    if (preset !== STANDARD_PRESET) {
      await screen.getByRole('button', STANDARD_PRESET).click()
      await screen.getByRole('menuitem').filter({ hasText: preset }).first().click()
      await expect(screen.getByRole('button', preset)).toBeVisible()
    }
    const nonce = String(Date.now())
    await sendPrompt(screen, `${prompt} ${nonce} 端到端验收：看行尾的图标。`)
    const row = (text: string) => browser.locator('.twc-root').filter({ hasText: text })
    const button = (text: string, name: string) => row(text).getByRole('button', { name, exact: true })

    // 点一下就转到后台。
    await expect(row(first)).toBeVisible({ timeout: 60_000 })
    await row(first).hover()
    await expect(button(first, '转后台')).toBeVisible()
    await expect(button(first, '停止')).toBeVisible()
    await app.screenshot(`${label}-1-hover`)
    await button(first, '转后台').click()
    await expect(row(first).filter({ hasText: '后台任务' })).toBeVisible()

    // 运行中的行首在转、后面在计时；转到后台的那一行都没有。
    await expect(row(second)).toBeVisible({ timeout: 30_000 })
    await expect(row(second).filter({ hasText: /[1-9]\d* 秒/ })).toBeVisible()
    await expect(browser.locator('.twc-ring')).toHaveCount(1)
    await expect(browser.locator('.twc-elapsed')).toHaveCount(1)

    // 展开后，图标在命令和「查看轨迹」之间。
    await row(second).getByText('Bash', { exact: true }).first().click()
    await expect(row(second).getByRole('button', '查看轨迹')).toBeVisible()
    await expect(button(second, '转后台')).toBeVisible()
    await app.screenshot(`${label}-2-open`)
    const edges = await browser.evaluate((text) => {
      const root = [...document.querySelectorAll('.twc-root')].find(card => (card.textContent ?? '').includes(text))
      return ['.twc-code', '.twc-controls', '.twc-inspect'].flatMap((selector) => {
        const box = root?.querySelector(selector)?.getBoundingClientRect()
        return box === undefined ? [] : [box.left, box.right]
      })
    }, second)
    expect(edges).toHaveLength(6)
    expect(edges).toEqual([...edges].sort((left, right) => left - right))

    // 三个一起淡入、一起淡出，位置始终不动：逐帧看透明度和坐标。
    const watch = (): Promise<{ seen: number[]; apart: number; places: number }> => browser.evaluate(async (text) => {
      const root = [...document.querySelectorAll('.twc-root')].find(card => (card.textContent ?? '').includes(text))!
      const frames: Array<[number, number, number]> = []
      for (const until = performance.now() + 900; performance.now() < until;) {
        await new Promise(resolve => requestAnimationFrame(resolve))
        const [buttons, pill] = [root.querySelector('.twc-controls'), root.querySelector('.twc-inspect')]
        frames.push([buttons === null ? -1 : Number(getComputedStyle(buttons).opacity), pill === null ? -1 : Number(getComputedStyle(pill).opacity), pill?.getBoundingClientRect().left ?? -1])
      }
      return {
        seen: [frames[0]![0], frames.at(-1)![0]],
        apart: Math.max(...frames.map(([buttons, pill]) => Math.abs(buttons - pill))),
        places: new Set(frames.map(([, , left]) => left)).size,
      }
    }, second)
    for (const [target, seen] of [[first, [1, 0]], [second, [0, 1]]] as const) {
      const watched = watch()
      await row(target).hover()
      const { apart, ...rest } = await watched
      expect(rest).toEqual({ seen, places: 1 })
      expect(apart).toBeLessThan(0.02)
    }

    // 右边的空白处仍能收起这一行。
    await browser.evaluate((text) => {
      const root = [...document.querySelectorAll('.twc-root')].find(card => (card.textContent ?? '').includes(text))
      const header = root?.querySelector('[data-disclosure-header]')
      return header?.dispatchEvent(new MouseEvent('click', { bubbles: true })) ?? false
    }, second)
    await expect(row(second).getByRole('button', '查看轨迹')).toHaveCount(0)

    // 后台的那一行只能停。
    await row(first).hover()
    await expect(button(first, '停止')).toBeVisible()
    await expect(button(first, '转后台')).toHaveCount(0)
    await app.screenshot(`${label}-3-background`)

    // 点一下就停。
    await row(second).hover()
    await button(second, '停止').click()
    await expect(row(second).filter({ hasText: '已停止' })).toBeVisible()
    await expect(screen.getByText(final)).toBeVisible({ timeout: 30_000 })
    await app.screenshot(`${label}-4-stopped`)

    // 已经转到后台的那条也一样，停完图标就没了。
    await row(first).hover()
    await button(first, '停止').click()
    await expect(browser.locator('.twc-control')).toHaveCount(0)

    const told = (await allModelRequests(mockUrl)).map(lastToolTextOf).join('\n')
    if (preset === STANDARD_PRESET) {
      expect(told).toMatch(/MOCK_SERVER_UP\n\n\[backgrounded as job \S+ \(moved to background by the user\), /)
      expect(told).toMatch(/MOCK_TESTS_UP\n[^]*\[stopped by the user\]/)
      expect(told).not.toContain('MOCK_TESTS_DONE')
    } else {
      expect(told).toContain('moved to background by the user')
      expect(told).toMatch(/\\?"stopped\\?":true/)
    }
    await expectNoPageErrors(browser)
  })
}
