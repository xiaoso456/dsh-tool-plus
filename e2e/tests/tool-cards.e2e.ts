/**
 * 工具卡片：同一串调用在标准预设和 PTC 预设里各走一遍，卡片应当一样好用。
 *
 * 图片故意读 `/tmp/…`：这是引擎自己的写法，宿主的侧边栏并不认识，
 * 只有卡片用了引擎真正打开的路径，点开才看得到图。
 *
 * @module e2e/tests/tool-cards
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import { expectNoPageErrors, openReady, sendPrompt, waitForTurnEnd } from './support/dsh-web'

const PTC_PRESET = 'Tool Plus PTC 增强版'
const STANDARD_PRESET = 'Tool Plus 标准增强版'

for (const { preset, prompt, final, label } of [
  { preset: STANDARD_PRESET, prompt: 'E2E-CARDS', final: 'MOCK_E2E_CARDS_FINAL', label: 'cards-standard' },
  { preset: PTC_PRESET, prompt: 'E2E-PTCCARDS', final: 'MOCK_E2E_PTCCARDS_FINAL', label: 'cards-ptc' },
]) {
  test(`${preset}：卡片能在侧边栏打开图片，并说清每次调用的结果`, { tags: ['smoke'] }, async ({ app, screen, browser }) => {
    await openReady(app, screen, browser)
    if (preset !== STANDARD_PRESET) {
      await screen.getByRole('button', STANDARD_PRESET).click()
      await screen.getByRole('menuitem').filter({ hasText: preset }).first().click()
      await expect(screen.getByRole('button', preset)).toBeVisible()
    }
    await sendPrompt(screen, `${prompt} ${String(Date.now())} 端到端验收：看工具卡片。`)
    await expect(screen.getByText(final)).toBeVisible({ timeout: 60_000 })
    await waitForTurnEnd(screen)

    const heads = await browser.evaluate(() => [...document.querySelectorAll('.twc-row')].map(row => row.textContent ?? ''))
    const head = (text: string): string => heads.find(row => row.includes(text)) ?? ''
    expect(head('跑一遍测试')).toContain('退出码 1')
    // 失败的编辑仍要说是哪个文件。
    expect(head('Could not find')).toContain('price.ts')

    // 编辑卡片展开后是差异对比，PTC 子调用里也一样。
    await screen.getByText('编辑', { exact: true }).first().click()
    await expect(browser.locator('.twc-root [data-diff]').first()).toBeVisible()
    await app.screenshot(label)

    // 收起的卡片上就有小图；点它，侧边栏里出现原图。
    await browser.locator('.twc-image[data-variant=row]').first().click()
    await expect.poll(async () => browser.evaluate(() =>
      [...document.querySelectorAll('img')].some(image => image.closest('.twc-root') === null && image.naturalWidth === 384),
    ), { timeout: 15_000 }).toBe(true)
    await app.screenshot(`${label}-side-bar`)
    await expectNoPageErrors(browser)
  })
}

test('用 /d/… 和 /D/… 写的路径也能读、改，并在侧边栏打开', { tags: ['smoke'] }, async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await sendPrompt(screen, `E2E-PATHS ${String(Date.now())} 端到端验收：看路径写法。`)
  await expect(screen.getByText('MOCK_E2E_PATHS_FINAL')).toBeVisible({ timeout: 60_000 })
  await waitForTurnEnd(screen)

  const cards = await browser.evaluate(() => [...document.querySelectorAll('.twc-row')].map(row => ({
    head: row.textContent ?? '', linked: row.querySelector('.twc-link') !== null,
  })))
  const edits = cards.filter(card => card.head.includes('bash-paths.ts') && card.head.includes('编辑'))
  expect(edits.map(card => card.linked)).toEqual([true, true])
  expect(edits[0]!.head).toContain('+1')
  // 目录在侧边栏里没有内容可看。
  expect(cards.find(card => card.head.includes('e2e/fixtures'))?.linked).toBe(false)

  // 第二张图是 /D/… 写法读的。
  await browser.locator('.twc-image[data-variant=row]').nth(1).click()
  await expect.poll(async () => browser.evaluate(() =>
    [...document.querySelectorAll('img')].some(image => image.closest('.twc-root') === null && image.naturalWidth === 384),
  ), { timeout: 15_000 }).toBe(true)
  await app.screenshot('cards-drive-paths')
  await expectNoPageErrors(browser)
})
