/**
 * The 「原生组件」 group of the 「全局」 tab: whether the native packages that npm
 * installs beside the plugin are there and work. They are optional
 * dependencies, so a failed download leaves no trace anywhere else.
 *
 * Host state (`native/status`), not settings. The group starts folded and opens
 * by itself when something is wrong, which then takes the place of the hint.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useEffect, type ReactNode } from 'react'
import { StatusText } from './controls.tsx'
import { SettingsGroup } from './group.tsx'
import type { BashPlusLocaleKey } from './locales.ts'
import { checkNotice, componentViews, type ComponentView } from './native-status-text.ts'
import { RowText } from './rows.tsx'
import type { NativeStatus } from './use-native-status.ts'

function ComponentRow(props: { id: string; title: string; hint: string; view?: ComponentView }): ReactNode {
  const { id, title, hint, view } = props
  return (
    <div className="tp-row" data-testid={`component-${id}`}>
      <RowText hint={view?.problem ?? hint} problem={view?.problem !== undefined}>
        <span className="tp-rowTitle">{title}</span>
      </RowText>
      <span role="status">{view === undefined ? null : <StatusText tone={view.tone}>{view.status}</StatusText>}</span>
    </div>
  )
}

export function NativeStatusPanel(props: {
  t: (key: BashPlusLocaleKey) => string
  status: NativeStatus
  onNotice: (text: string, ok: boolean) => void
}): ReactNode {
  const { t, status: { result, check }, onNotice } = props
  useEffect(() => { void check() }, [check])

  const recheck = async (): Promise<void> => {
    const checked = await check()
    const notice = checked === 'failed' ? { text: t('nativeComponentsCheckFailed'), ok: false } : checkNotice(t, componentViews(t, checked))
    onNotice(notice.text, notice.ok)
  }

  const views = result === undefined || result === 'failed' ? undefined : componentViews(t, result)
  const unknown: ComponentView | undefined = result === 'failed' ? { tone: 'error', status: t('nativeComponentsCheckFailed') } : undefined
  const wrong = unknown !== undefined || (views !== undefined && Object.values(views).some(({ tone }) => tone === 'error'))
  return (
    <SettingsGroup
      id="nativeComponents"
      title={t('nativeComponents')}
      startsFolded
      attention={wrong}
      note={views === undefined || wrong ? undefined : t('nativeComponentsFine')}
      action={{ label: t('nativeComponentsRefresh'), onClick: () => { void recheck() } }}
    >
      <ComponentRow id="engine" title={t('nativeEngine')} hint={t('nativeEngineHint')} view={views?.engine ?? unknown} />
      <ComponentRow id="bundled-commands" title={t('bundledCommands')} hint={t('bundledCommandsHint')} view={views?.bundledCommands ?? unknown} />
      <ComponentRow id="hidden-console" title={t('hiddenConsole')} hint={t('hiddenConsoleHint')} view={views?.hiddenConsole ?? unknown} />
    </SettingsGroup>
  )
}
