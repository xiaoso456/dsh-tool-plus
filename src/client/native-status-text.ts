/**
 * native/status 结果 → 每个组件一行的本地化文案（无 React/DOM 依赖，可单测）。
 * @module @xiaoso/dsh-tool-plus/client/native-status-text
 */
import type { BundledCommandsStatusValue, HiddenConsoleStatusValue, NativeComponentsValue, NativeStatusValue } from '../rpc/runtime-status.ts'
import type { BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

/** What one component's row says: its state in a word or two, and what is wrong when something is. */
export interface ComponentView {
  tone?: 'ok' | 'error'
  status: string
  problem?: string
}

/** For each reason: the short state, and the sentence that explains it. */
const ENGINE_PROBLEMS: Record<Extract<NativeStatusValue, { status: 'fallback' }>['reason'], [BashPlusLocaleKey, BashPlusLocaleKey]> = {
  'platform-unsupported': ['componentUnsupported', 'nativeEngineUnsupported'],
  'package-missing': ['componentMissing', 'nativeEngineMissing'],
  'version-mismatch': ['componentVersionMismatch', 'nativeEngineVersionMismatch'],
  'binary-missing': ['componentBinaryMissing', 'nativeEngineBinaryMissing'],
}

const COMMANDS_PROBLEMS: Record<Extract<BundledCommandsStatusValue, { status: 'failed' }>['reason'], [BashPlusLocaleKey, BashPlusLocaleKey]> = {
  'package-missing': ['componentMissing', 'bundledCommandsMissing'],
  'binary-missing': ['componentBinaryMissing', 'bundledCommandsBinaryMissing'],
  'not-loaded': ['componentNotLoaded', 'bundledCommandsNotLoaded'],
  'not-installed': ['componentNotWorking', 'bundledCommandsNotInstalled'],
  'not-runnable': ['componentNotWorking', 'bundledCommandsNotRunnable'],
}

const CONSOLE_PROBLEMS: Record<Extract<HiddenConsoleStatusValue, { status: 'failed' }>['reason'], [BashPlusLocaleKey, BashPlusLocaleKey]> = {
  'package-missing': ['componentMissing', 'hiddenConsoleMissing'],
  'not-loaded': ['componentNotLoaded', 'hiddenConsoleNotLoaded'],
  'alloc-failed': ['componentNotWorking', 'hiddenConsoleAllocFailed'],
}

function loaded(t: Translate, version: string): ComponentView {
  return { tone: 'ok', status: t('componentLoaded').replace('{version}', version) }
}

function broken(t: Translate, [status, problem]: [BashPlusLocaleKey, BashPlusLocaleKey]): ComponentView {
  return { tone: 'error', status: t(status), problem: t(problem) }
}

export function engineView(t: Translate, value: NativeStatusValue): ComponentView {
  return value.status === 'active' ? loaded(t, value.version) : broken(t, ENGINE_PROBLEMS[value.reason])
}

export function bundledCommandsView(t: Translate, value: BundledCommandsStatusValue): ComponentView {
  if (value.status === 'active') return loaded(t, value.version)
  const view = broken(t, COMMANDS_PROBLEMS[value.reason])
  return value.reason === 'not-installed' ? { ...view, problem: view.problem?.replace('{dir}', () => value.dir) } : view
}

export function hiddenConsoleView(t: Translate, value: HiddenConsoleStatusValue): ComponentView {
  switch (value.status) {
    case 'active': return loaded(t, value.version)
    case 'not-needed': return { status: t('componentNotNeeded') }
    case 'failed': return broken(t, CONSOLE_PROBLEMS[value.reason])
  }
}

export function componentViews(t: Translate, value: NativeComponentsValue): Record<keyof NativeComponentsValue, ComponentView> {
  return {
    engine: engineView(t, value.engine),
    bundledCommands: bundledCommandsView(t, value.bundledCommands),
    hiddenConsole: hiddenConsoleView(t, value.hiddenConsole),
  }
}

/** What to say after a check the user asked for: its rows often stay as they were. */
export function checkNotice(t: Translate, views: Record<string, ComponentView>): { text: string; ok: boolean } {
  const wrong = Object.values(views).filter(({ tone }) => tone === 'error').length
  return wrong === 0
    ? { text: t('nativeComponentsAllFine'), ok: true }
    : { text: t('nativeComponentsSomeWrong').replace('{count}', String(wrong)), ok: false }
}
