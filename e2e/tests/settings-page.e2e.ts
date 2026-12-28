/**
 * 设置页画得出每一个设置。
 *
 * 字段表（`src/config/fields.ts`）是唯一来源，用例直接照着它走：加、删、改名一个设置都不用
 * 改这里，但凡有一项没画出来就会红。另拿一个页签断默认值，并留亮暗两套截图。
 *
 * @module e2e/tests/settings-page
 */

import { test } from '@e2e-dev/web'
import { expect } from 'e2e'
import { zh } from '../../src/client/locales.ts'
import { BASH_SUBTABS, bashSubtabOf, isFieldShown, TOOL_PLUS_FIELDS, TOOL_PLUS_TABS, toolPlusField, type ToolPlusField } from '../../src/config/fields.ts'
import { closeSettings, currentTheme, expectNoPageErrors, openPluginPage, openReady, openSettings, setTheme } from './support/dsh-web'

const fieldsOf = (tab: string): ToolPlusField[] => TOOL_PLUS_FIELDS.filter(field => field.tool === tab)

/** 默认状态下就该看得见的字段；其余要先拨动别的开关。 */
const shownByDefault = (field: ToolPlusField): boolean => isFieldShown(field, name => toolPlusField(name)?.default)

test('每个页签都画出自己的全部设置', { tags: ['smoke'] }, async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()

  await expect(screen.getByRole('tab', { name: zh.tabWeb, exact: true })).toBeVisible()
  // 页签条能横向滚动，放不下时后面的页签会藏起来，所以常规窗口里必须一次放得下。
  expect(await browser.evaluate(() => {
    const strip = document.querySelector('[data-tps-tab]')?.parentElement
    return strip ? strip.scrollWidth - strip.clientWidth : null
  })).toBe(0)

  const expectShown = async (fields: ToolPlusField[]): Promise<void> => {
    for (const field of fields.filter(shownByDefault)) {
      await expect(screen.getByText(zh[field.labelKey], { exact: true }).first()).toBeVisible()
    }
  }
  for (const tab of TOOL_PLUS_TABS) {
    await screen.getByRole('tab', { name: zh[tab.labelKey], exact: true }).tap()
    if (tab.id !== 'bash') {
      await expectShown(fieldsOf(tab.id))
      continue
    }
    for (const sub of BASH_SUBTABS) {
      await screen.getByRole('tab', { name: zh[sub.labelKey], exact: true }).tap()
      await expectShown(fieldsOf('bash').filter(field => bashSubtabOf(field) === sub.id))
    }
  }

  // 原生组件不是设置，不在字段表里；平时收着，只说一句正常。展开后，引擎在跑就该说它已加载。
  await screen.getByRole('tab', { name: zh.tabWeb, exact: true }).tap()
  await expect(screen.getByText(zh.nativeComponentsFine, { exact: true })).toBeVisible()
  await expect(screen.getByTestId('component-engine')).toBeHidden()
  await screen.getByRole('button', { name: zh.nativeComponents, exact: true }).tap()
  await expect(screen.getByTestId('component-engine')).toContainText(zh.componentLoaded.replace('{version}', ''))
  await expect(screen.getByTestId('component-bundled-commands')).toContainText(zh.bundledCommands)
  await expect(screen.getByTestId('component-bundled-commands')).toContainText(zh.componentLoaded.replace('{version}', ''))
  await expect(screen.getByTestId('component-hidden-console')).toContainText(zh.hiddenConsole)
  // 结果多半和上次一样，所以点了要另外说一声。
  await screen.getByRole('button', { name: zh.nativeComponentsRefresh, exact: true }).tap()
  await expect(screen.getByText(/^检测完成/)).toBeVisible()

  // 说明只占一行，放不下的部分悬停看全文；拿默认可见的最长那条说明来试。
  const [longest] = TOOL_PLUS_FIELDS.filter(shownByDefault).flatMap(({ tool, hintKey }) => hintKey === undefined ? [] : [{ tool, hint: zh[hintKey] }]).sort((a, b) => b.hint.length - a.hint.length)
  await screen.getByRole('tab', { name: zh[TOOL_PLUS_TABS.find(tab => tab.id === longest?.tool)!.labelKey], exact: true }).tap()
  await screen.getByText(longest!.hint, { exact: true }).hover()
  await expect(screen.getByRole('tooltip')).toContainText(longest!.hint)

  await closeSettings(screen)
  await expectNoPageErrors(browser)
})

test('开关停在各自的默认值，亮暗两套配色都画得出来', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  /** 进来先记下当前配色，跑完还原，别给后面的用例留下一套不是它预期的主题。 */
  const initial = await currentTheme(browser)
  const switches = fieldsOf('writeEdit').filter(field => field.kind === 'boolean' && shownByDefault(field))

  try {
    for (const theme of ['light', 'dark'] as const) {
      await openSettings(screen)
      await setTheme(screen, browser, theme)
      await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
      await screen.getByRole('tab', { name: zh.tabWriteEdit, exact: true }).tap()
      for (const field of switches) {
        const toggle = screen.getByRole('checkbox', zh[field.labelKey])
        if (field.default === true) await expect(toggle).toBeChecked()
        else await expect(toggle).not.toBeChecked()
      }
      // 文件名用 ASCII：非 ASCII 标签会被产物命名规则折成一串下划线。
      await app.screenshot(`write-edit-tab-${theme}`)
      await closeSettings(screen)
    }
  } finally {
    await openSettings(screen)
    await setTheme(screen, browser, initial)
    await closeSettings(screen)
  }

  await expectNoPageErrors(browser)
})

test('分组收起后，切走再回来还是收着', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  const openTab = (tab: 'tabSearch' | 'tabWeb') => screen.getByRole('tab', { name: zh[tab], exact: true }).tap()
  const setting = screen.getByText(zh.grepCaseDefault, { exact: true })
  await openTab('tabSearch')
  await expect(setting).toBeVisible()
  await screen.getByRole('button', { name: zh.groupGrep, exact: true }).tap()
  await expect(setting).toBeHidden()
  await openTab('tabWeb')
  await openTab('tabSearch')
  await expect(setting).toBeHidden()
  await screen.getByRole('button', { name: zh.groupGrep, exact: true }).tap()
  await expect(setting).toBeVisible()
  await closeSettings(screen)
  await expectNoPageErrors(browser)
})

test('关掉初始化脚本，编辑它的那一行立刻收起，打开又回来', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabBash, exact: true }).tap()
  const toggle = screen.getByRole('checkbox', zh.bashInitEnabled)
  const editor = screen.getByText(zh.bashInitRowTitle, { exact: true })
  await expect(editor).toBeVisible()
  // 都没有保存：跟着开关走，不等宿主。
  await toggle.uncheck()
  await expect(editor).toBeHidden()
  await toggle.check()
  await expect(editor).toBeVisible()
  await closeSettings(screen)
  await expectNoPageErrors(browser)
})

test('一项设置让别的设置不起作用时，那些设置立刻收起', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabRead, exact: true }).tap()

  // 探测浏览器是一个按钮，不是表单里的设置，也要跟着走。
  const probe = screen.getByText(zh.browserProbe, { exact: true })
  await expect(probe).toBeVisible()
  await screen.getByRole('checkbox', zh.browserReaderEnabled).uncheck()
  await expect(probe).toBeHidden()

  const imageSettings = [zh.imagesAutoResize, zh.imagesResizeMaxSide, zh.imagesInputMaxBytes].map(name => screen.getByText(name, { exact: true }))
  await screen.getByRole('checkbox', zh.imagesBlockImages).check()
  for (const setting of imageSettings) await expect(setting).toBeHidden()
  await screen.getByRole('checkbox', zh.imagesBlockImages).uncheck()
  for (const setting of imageSettings) await expect(setting).toBeVisible()

  await closeSettings(screen)
  await expectNoPageErrors(browser)
})

test('点一下就能测出打开文件的速度', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabWeb, exact: true }).tap()
  await app.screenshot('global-tab')
  // 标题旁的说明要整张放得进窗口。
  await screen.getByRole('button', { name: `${zh.fileOpenProbe} ${zh.tipLabel}`, exact: true }).hover()
  await expect(screen.getByRole('tooltip')).toContainText(zh.fileOpenToolsMostNames)
  expect(await browser.evaluate(() => {
    const card = document.querySelector('[role="tooltip"]')!.getBoundingClientRect()
    return card.top >= 0 && card.bottom <= window.innerHeight && card.right <= window.innerWidth
  })).toBe(true)
  await app.screenshot('file-open-about')
  await screen.getByRole('button', { name: zh.actionStart, exact: true }).tap()
  // 快慢取决于这台机器装了什么，只断言测出了时间。
  await expect(screen.getByText(/\d+\.\d{2} 毫秒/).first()).toBeVisible({ timeout: 15_000 })
  // 结果出在按钮下面，得滚进面板里才看得见。
  await expect.poll(() => browser.evaluate(() => {
    const result = document.querySelector('.tp-actionResult')?.getBoundingClientRect()
    const panel = document.querySelector('.tps-panel')?.getBoundingClientRect()
    return result !== undefined && panel !== undefined && result.top >= panel.top && result.bottom <= panel.bottom + 1
  }), { timeout: 5_000 }).toBe(true)
  await app.screenshot('file-open-probe')

  // 再测一次，检测期间这一行和按钮的大小都不能变。
  const checkAgain = await browser.evaluate(async () => {
    const row = document.querySelector('.tp-actionField')!
    const button = row.querySelector<HTMLButtonElement>('.tp-button')!
    const size = (): string => [row.getBoundingClientRect().height, button.offsetWidth].map(Math.round).join('x')
    const sizes = new Set([size()])
    let ran = false
    button.click()
    const deadline = performance.now() + 15_000
    while (performance.now() < deadline) {
      await new Promise(requestAnimationFrame)
      const running = button.getAttribute('aria-disabled') === 'true'
      if (ran && !running) break
      ran ||= running
      sizes.add(size())
    }
    return { ran, sizes: [...sizes] }
  })
  expect(checkAgain.ran).toBe(true)
  expect(checkAgain.sizes).toHaveLength(1)
  await expectNoPageErrors(browser)
})

test('插件页的「设置」标签里直接是设置，跟着整页滚动，改了能存', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  await openPluginPage(screen)
  await expect(screen.getByRole('tab', { name: zh.tabWeb, exact: true })).toBeVisible()
  // 页头已经有名字和简介，这里不再写一遍。
  await expect(screen.getByRole('heading', { name: zh.pageTitle, exact: true, level: 2 })).toHaveCount(0)
  // 设置就在这一页，组件行不再带一个打开同一份设置的链接。
  await expect(screen.getByRole('switch', '启用组件 Oh My Pi 工具增强')).toHaveCount(1)
  await expect(screen.getByRole('button', '配置 Oh My Pi 工具增强')).toHaveCount(0)

  // Read 页签很长：面板自己不滚，保存栏停在窗口底部。
  await screen.getByRole('tab', { name: zh.tabRead, exact: true }).tap()
  const layout = () => browser.evaluate(() => {
    const panel = document.querySelector('.tps-panel')!
    const footer = document.querySelector('.tps-footer')!.getBoundingClientRect()
    return { inner: panel.scrollHeight - panel.clientHeight, belowWindow: Math.max(0, Math.round(footer.bottom - window.innerHeight)), footerTop: Math.round(footer.top) }
  })
  await expect.poll(async () => { const { inner, belowWindow } = await layout(); return { inner, belowWindow } }).toEqual({ inner: 0, belowWindow: 0 })
  await app.screenshot('plugin-page-settings')

  const toggle = screen.getByRole('checkbox', zh.browserReaderEnabled)
  const save = screen.getByRole('button', { name: zh.save, exact: true })
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await save.tap()
  await expect(screen.getByText(zh.saved, { exact: true })).toBeVisible()

  // 设置弹窗里是同一份设置。
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabRead, exact: true }).last().tap()
  await expect(screen.getByRole('checkbox', zh.browserReaderEnabled).last()).not.toBeChecked()
  await app.screenshot('settings-dialog-over-plugin-page')
  await closeSettings(screen)

  await toggle.check()
  await save.tap()
  await expect(toggle).toBeChecked()
  await expect(save).toBeDisabled()
  await expectNoPageErrors(browser)
})

test('停用插件，设置里的入口跟着消失，启用后回来', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)
  const entry = screen.getByRole('button', { name: 'Tool Plus', exact: true })
  const toggle = screen.getByRole('switch', '启用组件 Oh My Pi 工具增强')
  await openPluginPage(screen)
  try {
    await toggle.tap()
    await expect(toggle).not.toBeChecked({ timeout: 30_000 })
    await expect(screen.getByRole('tab', { name: zh.tabWeb, exact: true })).toHaveCount(0, { timeout: 30_000 })
    await openSettings(screen)
    await expect(screen.getByRole('button', '通用设置')).toBeVisible()
    await expect(entry).toHaveCount(0)
    await closeSettings(screen)
  } finally {
    await toggle.tap()
    await expect(toggle).toBeChecked({ timeout: 30_000 })
  }
  await expect(screen.getByRole('tab', { name: zh.tabWeb, exact: true })).toBeVisible({ timeout: 30_000 })
  await openSettings(screen)
  await expect(entry).toBeVisible()
  await closeSettings(screen)
  await expectNoPageErrors(browser)
})
