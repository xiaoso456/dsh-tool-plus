/**
 * PTC 子调用读图：展开 `read` 子卡片能看到缩略图，点开缩略图能看到原图。
 *
 * 这条用例走真宿主 + 假供应商 + 真浏览器：模型在 PTC 预设里发一条 `run_code`，
 * 程序里 `await tools.read(...)` 读 `assets/icon.png`。`transcriptView: verbose`
 * 让程序调用行默认展开，但 `read` 自己的卡片仍要点一下才展开。修复前这一下之后
 * 只有通用卡的文字；修复后应出现插件的图片卡与灯箱。
 *
 * @module e2e/tests/ptc-image-subcall
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import {
  expectNoPageErrors,
  openReady,
  sendPrompt,
  waitForModelRequest,
  waitForTurnEnd,
} from './support/dsh-web'

const PTC_PRESET = 'Tool Plus PTC 增强版'
const STANDARD_PRESET = 'Tool Plus 标准增强版'

test('PTC 子调用里的 read 图片能展开缩略图并点开原图', { tags: ['smoke'] }, async ({ app, screen, browser }) => {
  const nonce = `E2E-PTCIMG-${String(Date.now())}`
  const { mockUrl } = await openReady(app, screen, browser)
  // 预设芯片本身是菜单触发器（「模式」下拉是更早版本的入口）。
  await screen.getByRole('button', STANDARD_PRESET).click()
  await screen.getByRole('menuitem').filter({ hasText: PTC_PRESET }).first().click()
  await expect(screen.getByRole('button', PTC_PRESET)).toBeVisible()

  await sendPrompt(
    screen,
    `${nonce} 端到端验收：在 PTC 模式里用 run_code 调用 read 读一张图标，确认卡片能看图和放大，不要自由发挥。`,
  )
  await expect(screen.getByText('MOCK_E2E_PTCIMG_FINAL')).toBeVisible({ timeout: 120_000 })
  await waitForTurnEnd(screen)
  await waitForModelRequest(mockUrl, (row) => row.turn === 'ptcimg-02-final', 30_000)

  // 这张读图卡必须真的挂在 PTC 的 data-subcalls 容器里，而不是别处的根调用卡片。
  await expect(browser.locator('.twc-root').first()).toBeVisible({ timeout: 10_000 })
  expect(await browser.evaluate(() => {
    const root = document.querySelector('.twc-root')
    return root !== null && root.closest('[data-subcalls]') !== null
  })).toBe(true)

  // 程序调用行在 verbose 下已展开；read 自己的卡片默认折叠，点开后才会挂出图片分支。
  // 点标题文字，不要点整行中心：整行里嵌着文件路径按钮，点中心会打开文件查看器。
  const readTitle = screen.getByText('读取', { exact: true })
  await readTitle.scrollIntoView()
  await readTitle.click()

  const frame = browser.locator('.twc-imgFrame')
  await expect(frame).toBeVisible({ timeout: 10_000 })
  await expect(browser.locator('.twc-mediaImg')).toBeVisible()
  const natural = await browser.evaluate(() => {
    const img = document.querySelector('.twc-mediaImg')
    return img instanceof HTMLImageElement ? { width: img.naturalWidth, height: img.naturalHeight } : null
  })
  expect(natural).toEqual({ width: 384, height: 384 })

  await app.screenshot('ptc-image-card')

  await frame.click()
  await expect(screen.getByRole('dialog', '原图预览')).toBeVisible()
  await expect(browser.locator('.twc-lightboxImg')).toBeVisible()
  // Wait for the image decode and the 160–180ms entrance animation before the
  // screenshot, so the evidence never catches a half-transparent frame.
  await browser.evaluate(async () => {
    const image = document.querySelector('.twc-lightboxImg')
    if (image instanceof HTMLImageElement) await image.decode().catch(() => undefined)
    const animations = [...document.querySelectorAll('.twc-lightbox, .twc-lightboxImg')]
      .flatMap((node) => node.getAnimations())
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)))
    return true
  })
  await app.screenshot('ptc-image-lightbox')

  await expectNoPageErrors(browser)
})
