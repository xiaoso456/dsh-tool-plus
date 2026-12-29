/**
 * 插件自己的设置页：把「启用 ast_grep」关掉再保存，**会话工具面当轮就少掉它**；拨回去又回来。
 *
 * 断言落在假供应商真实收到的请求里的 `tools` 数组——那是宿主工具注册表在那一刻的投影。
 * 比看界面上的开关更硬：开关只是草稿（这个页面是暂存式的，改完必须点「保存」），工具面才是后果。
 *
 * 本用例刻意不用 `E2E-RUN` 当标记：场景里的主轮次按那个前缀匹配，换了标记就落到 fallback
 * （只回一句话、不跑工具），正好只花一轮往返当证据。
 *
 * @module e2e/tests/settings-tools
 */

import { test } from '@e2e-dev/web'
import { expect, type Screen } from 'e2e'
import { zh } from '../../src/client/locales.ts'
import { TOOL_PLUS_FIELDS } from '../../src/config/fields.ts'
import { closeSettings, expectNoPageErrors, newSession, openReady, openSettings, sendPrompt, toolNamesOf, waitForMainTurnRequest, waitForModelRequest } from './support/dsh-web'

/** 开关的无障碍名（`src/client/locales.ts` 的 `astGrepEnabled`）。 */
const AST_GREP_TOGGLE = '启用 ast_grep'

/**
 * 走界面把 ast_grep 的开关拨到想要的状态。
 *
 * 每一步都取界面上真有的字：设置入口、导航项、页签、开关的无障碍名。不碰 CSS 类名——
 * 那是宿主的构建产物。
 */
async function setAstGrep(screen: Screen, on: boolean): Promise<void> {
  // 入口只有一条实现（support/dsh-web.ts 的 openSettings）：宿主的「设置」挂在账号菜单里，
  // 不是侧栏底部一颗叫「设置」的按钮。
  await openSettings(screen)
  await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
  await screen.getByRole('tab', { name: zh.tabSearch, exact: true }).tap()

  const toggle = screen.getByRole('checkbox', AST_GREP_TOGGLE)
  if (on) await toggle.check()
  else await toggle.uncheck()

  // 暂存式表单：改完必须保存。已经是目标状态时（例如上一轮崩溃留下的）按钮是禁用的，
  // 此时没有草稿可存，点了会白等到动作超时。
  const save = screen.getByRole('button', { name: '保存', exact: true })
  if (await save.isEnabled()) {
    await save.tap()
    // 保存落定＝草稿归零、按钮回到禁用。保存中标签会变成「保存中…」，那一刻按钮查不到，
    // 读失败会让 poll 继续轮询而不是判负。
    await expect.poll(() => save.isEnabled(), { timeout: 15_000, message: '「保存」没有落定' }).toBe(false)
  }

  const close = screen.getByRole('button', { name: '关闭', exact: true })
  await close.tap()
  await expect(close).toBeHidden({ timeout: 10_000 })
}

/** 保存并关掉设置面板（暂存式表单：不点保存等于没改）。 */
async function saveAndClose(screen: Screen): Promise<void> {
  const save = screen.getByRole('button', { name: '保存', exact: true })
  if (await save.isEnabled()) {
    await save.tap()
    await expect.poll(() => save.isEnabled(), { timeout: 15_000, message: '「保存」没有落定' }).toBe(false)
  }
  const close = screen.getByRole('button', { name: '关闭', exact: true })
  await close.tap()
  await expect(close).toBeHidden({ timeout: 10_000 })
}

/**
 * glob 的两个条数配置（默认值 / 上限）必须真的出现在面板上，而且改完能存下来。
 *
 * 为什么值得一条 e2e：这两个键是 DSH 自己加的（上游是常量），只靠单测证明"引擎读得到"，
 * 证明不了"设置页画得出来、存得进 profile"。走一遍 改值 → 保存 → 重开读回 → 还原，
 * 三步都成立才算接上了。存的是测试 profile 的 `cordis.patch.yml`，启动接线每轮重写它，
 * 所以中途失败也留不下脏状态。
 */
test('glob 的条数配置在设置页可改并持久化', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)

  const openSearchTab = async (): Promise<void> => {
    await openSettings(screen)
    await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
    await screen.getByRole('tab', { name: zh.tabSearch, exact: true }).tap()
  }

  await openSearchTab()
  const defaultField = screen.getByRole('textbox', '单次结果条数（默认）')
  const maxField = screen.getByRole('textbox', '单次结果上限')
  await expect(defaultField).toBeVisible()
  await expect(maxField).toBeVisible()
  // 图要在面板开着的时候拍：这张图的用途就是证明两个键画得出来。
  await app.screenshot('glob-limit-config')
  const original = await maxField.inputValue()

  await maxField.fill('150')
  await saveAndClose(screen)

  // 重开：值真的落进了 profile，而不只是留在这张草稿表里
  await openSearchTab()
  expect(await screen.getByRole('textbox', '单次结果上限').inputValue()).toBe('150')
  await screen.getByRole('textbox', '单次结果上限').fill(original)
  await saveAndClose(screen)

  await expectNoPageErrors(browser)
})

test('设置页关掉 ast_grep 会当轮改变会话工具面', async ({ app, screen, browser }) => {
  const { mockUrl } = await openReady(app, screen, browser)

  /** 发一句、拿这次请求里的工具名。标记每次唯一，免得被上一轮的对话文本蒙混过去。 */
  const ask = async (stage: string): Promise<string[]> => {
    const marker = `E2E-TOGGLE-${stage}-${String(Date.now())}`
    await sendPrompt(screen, marker)
    const row = await waitForMainTurnRequest(mockUrl, marker)
    return toolNamesOf(row)
  }

  // 起点：测试 profile 的补丁层把 astGrepEnabled 打开着。
  expect(await ask('before')).toContain('ast_grep')

  await setAstGrep(screen, false)
  try {
    expect(await ask('off')).not.toContain('ast_grep')
  } finally {
    // 拨回原状：这一步同时验另一个方向——启用后当轮又挂回来。保存落在测试 profile 的
    // `cordis.patch.yml`（宿主自己的写路径），而启动接线每轮都会重写那份文件，
    // 所以即便这里中途失败，也留不下跨轮的脏状态。
    await setAstGrep(screen, true)
  }

  expect(await ask('back')).toContain('ast_grep')
  await expectNoPageErrors(browser)
  await app.screenshot('restored')
})

test('「官方工具」列出这个 DSH 带的工具，关掉的不再给新会话', async ({ app, screen, browser }) => {
  const { mockUrl } = await openReady(app, screen, browser)
  const ask = async (stage: string): Promise<string[]> => {
    await newSession(screen)
    const marker = `E2E-OFFICIAL-${stage}-${String(Date.now())}`
    await sendPrompt(screen, marker)
    return toolNamesOf(await waitForMainTurnRequest(mockUrl, marker))
  }
  const turn = async (label: string, on: boolean): Promise<void> => {
    await openSettings(screen)
    await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
    await screen.getByRole('tab', { name: zh.tabWeb, exact: true }).tap()
    const toggle = screen.getByRole('checkbox', label)
    const heading = screen.getByRole('button', { name: zh.groupOfficialTools, exact: true })
    // 默认收着；点开过以后，重开设置仍然展开。
    if (on) await expect(toggle).toBeVisible()
    else {
      await expect(toggle).toBeHidden()
      await expect(screen.getByText(zh.officialToolsOff.replace('{names}', [zh.officialSchedules, zh.officialPluginManager].join(zh.listSeparator)), { exact: true })).toBeVisible()
      await app.screenshot('official-tools-folded')
      await heading.tap()
    }
    if (on) await toggle.check()
    else await toggle.uncheck()
    await app.screenshot(`official-tools-${on ? 'on' : 'off'}`)
    await saveAndClose(screen)
  }

  // 定时任务默认就是关的。
  const before = await ask('before')
  expect(before).toContain('todo_write')
  expect(before).not.toContain('schedule_create')

  await turn(zh.officialTodo, false)
  try {
    expect(await ask('off')).not.toContain('todo_write')
  } finally {
    await turn(zh.officialTodo, true)
  }
  expect(await ask('back')).toContain('todo_write')
  await expectNoPageErrors(browser)
})

test('「最大超时」存下后，模型看到的说明和命令的时限都跟着变', async ({ app, screen, browser }) => {
  const { mockUrl } = await openReady(app, screen, browser)
  const field = screen.getByRole('textbox', zh.maxTimeoutMs)

  const setLimit = async (value: string): Promise<string> => {
    await openSettings(screen)
    await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
    await screen.getByRole('tab', { name: zh.tabBash, exact: true }).tap()
    await screen.getByRole('tab', { name: zh.cmdSubtabBehavior, exact: true }).tap()
    const before = await field.inputValue()
    await field.fill(value)
    await app.screenshot(`max-timeout-${value}`)
    await saveAndClose(screen)
    return before
  }
  /** 新会话里跑同一条要跑五秒、写了 60 秒超时的命令，等到 `outcome` 送达模型。 */
  const run = async (outcome: string): Promise<{ timeout: string; seen: string }> => {
    const marker = `E2E-LIMIT-${String(Date.now())}`
    await newSession(screen)
    await sendPrompt(screen, marker)
    const row = await waitForModelRequest(mockUrl, candidate => {
      const seen = JSON.stringify((candidate.body as { messages?: unknown }).messages)
      return candidate.turn !== '00-title' && seen.includes(marker) && seen.includes(outcome)
    })
    const { tools, messages } = row.body as { tools: Array<{ function: { name: string; parameters: { properties: Record<string, { description: string }> } } }>; messages: unknown }
    return { timeout: tools.find(tool => tool.function.name === 'bash')!.function.parameters.properties.timeout!.description, seen: JSON.stringify(messages) }
  }

  const expectUnlimited = async (): Promise<void> => {
    const { timeout, seen } = await run('MOCK_E2E_LIMIT_DONE\\n')
    expect(timeout).not.toContain('maximum')
    expect(seen).not.toContain('clamped')
  }

  await expectUnlimited()
  const original = await setLimit('3000')
  try {
    const limited = await run('timed out after 3 seconds')
    expect(limited.timeout).toContain('maximum is 3.')
    expect(limited.seen).toContain('clamped to 3s (requested 60s)')
    expect(limited.seen).not.toContain('MOCK_E2E_LIMIT_DONE\\n')
  } finally {
    await setLimit(original)
  }
  await expectUnlimited()
  await expectNoPageErrors(browser)
})

test('命令说明的提示词能套用中文模板，存下后模型就收到它，清空又回到默认', async ({ app, screen, browser }) => {
  const { mockUrl } = await openReady(app, screen, browser)
  const editor = screen.getByRole('textbox', { name: zh.bashDescriptionPrompt, exact: true })
  const dialog = browser.locator('.tpt-dialog')
  const inDialog = (name: string) => dialog.getByRole('button', { name, exact: true })

  const openEditor = async (): Promise<void> => {
    await openSettings(screen)
    await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
    await screen.getByRole('tab', { name: zh.tabBash, exact: true }).tap()
    await screen.getByRole('button', { name: `${zh.bashInitEdit} ${zh.bashDescriptionPrompt}`, exact: true }).tap()
    await expect(editor).toBeVisible()
  }
  const saveEditor = async (): Promise<void> => {
    await inDialog(zh.save).tap()
    await expect(dialog).toBeHidden()
    await closeSettings(screen)
  }
  /** 新会话里模型收到的 `description` 参数说明。 */
  const received = async (): Promise<string> => {
    const marker = `E2E-PROMPT-${String(Date.now())}`
    await newSession(screen)
    await sendPrompt(screen, marker)
    const { tools } = (await waitForMainTurnRequest(mockUrl, marker)).body as { tools: Array<{ function: { name: string; parameters: { properties: Record<string, { description: string }> } } }> }
    return tools.find(tool => tool.function.name === 'bash')!.function.parameters.properties.description!.description
  }

  const original = await received()
  await openEditor()
  // 没改过时框是空的，灰字就是模型现在收到的那一段。
  expect(await editor.inputValue()).toBe('')
  await expect(editor).toHaveAttribute('placeholder', original)
  await app.screenshot('description-prompt-default')
  await inDialog('简体中文').tap()
  const chinese = await editor.inputValue()
  expect(chinese).toContain('必须用简体中文写')
  await app.screenshot('description-prompt-chinese')

  // 没保存就关：先问，选「继续编辑」文字还在。
  await inDialog(zh.bashInitCancel).tap()
  await inDialog(zh.cmdCloseKeep).tap()
  expect(await editor.inputValue()).toBe(chinese)
  try {
    await saveEditor()
    expect(await received()).toBe(chinese)
  } finally {
    await openEditor()
    await inDialog(zh.textEditorDefault).tap()
    await saveEditor()
  }
  expect(await received()).toBe(original)
  await expectNoPageErrors(browser)
})

/** 「压缩」页平时只有一个开关，打开后才有其余设置，所以按默认状态画页签的用例看不到它们。 */
test('打开压缩后它的设置都画得出来，顺序和数值能存下来', async ({ app, screen, browser }) => {
  await openReady(app, screen, browser)

  const openCompactionTab = async (): Promise<void> => {
    await openSettings(screen)
    await screen.getByRole('button', { name: 'Tool Plus', exact: true }).tap()
    await screen.getByRole('tab', { name: zh.tabCompaction, exact: true }).tap()
  }
  const enabled = screen.getByRole('checkbox', zh.compactionEnabled)
  const trigger = screen.getByRole('textbox', zh.compactionTriggerPercent)
  const retries = screen.getByRole('textbox', zh.compactionRetryCount)
  const softUp = screen.getByRole('button', { name: `${zh.orderMoveUp} ${zh.optCompactSoft}`, exact: true })
  const handoffUp = screen.getByRole('button', { name: `${zh.orderMoveUp} ${zh.optCompactHandoff}`, exact: true })

  await openCompactionTab()
  await enabled.check()
  await screen.getByRole('button', zh.compactionTrigger).tap()
  await screen.getByRole('menuitem', zh.optTriggerPercent).tap()
  const advanced = screen.getByText(zh.compactionSoftThinking, { exact: true }).first()
  await expect(advanced).toBeHidden()
  await app.screenshot('compaction-tab-on')
  await screen.getByRole('button', `${zh.compactionMethods} ${zh.tipLabel}`).hover()
  await expect(screen.getByRole('tooltip')).toContainText(zh.compactShakeModel)
  await app.screenshot('compaction-methods-compared')
  await screen.getByRole('button', zh.groupAdvanced).tap()
  // 三种触发方式只显示选中的那一个数。
  for (const field of TOOL_PLUS_FIELDS.filter(({ tool, name }) => tool === 'compaction' && name !== 'compactionTriggerTokens')) {
    await expect(screen.getByText(zh[field.labelKey], { exact: true }).first()).toBeVisible()
  }
  await softUp.tap()
  await trigger.fill('60')
  // 有范围的数：超出范围不让存，并说清楚能填什么。
  await retries.fill('99')
  await expect(screen.getByText(zh.invalidWholeNumber.replace('{min}', '0').replace('{max}', '10'), { exact: true }).first()).toBeVisible()
  await expect(screen.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
  await retries.fill('0')
  await saveAndClose(screen)

  await openCompactionTab()
  await expect(enabled).toBeChecked()
  // 排第一的不能再上移：soft 已经在 handoff 前面。
  await expect(softUp).toBeDisabled()
  expect(await trigger.inputValue()).toBe('60')
  // 「高级设置」上次展开过，重开设置后仍然展开。
  expect(await retries.inputValue()).toBe('0')

  // 还原，别让后面的用例在开着压缩的会话里跑。
  await handoffUp.tap()
  await trigger.fill('80')
  await retries.fill('')
  await enabled.uncheck()
  await saveAndClose(screen)
  await expectNoPageErrors(browser)
})
