/**
 * Bash init-script row + editor dialog (issue #5).
 *
 * The row lives in the Bash tab and reports which content a shell would
 * source right now (built-in default vs. the user's copy). The dialog edits
 * that copy, offers 恢复默认, and 试运行 spawns a real shell that sources the
 * draft so PATH and bash resolution are visible before saving.
 *
 * 三条退出路径（Esc、遮罩、取消）统一走 `requestClose`：有未保存草稿时先问，
 * 请求进行中不让关。弹窗外观和键盘规则都是宿主 `Modal` 的，这里只留业务。
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  BASH_INIT_RESET_ENDPOINT,
  BASH_INIT_SAVE_ENDPOINT,
  BASH_INIT_STATUS_ENDPOINT,
  BASH_INIT_TEST_ENDPOINT,
  type BashInitSavePayload,
  type BashInitStatusValue,
  type BashInitTestPayload,
  type BashInitTestValue,
} from '../rpc/bash-init.ts'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import { ConfirmSwap, ControlButton, type Question } from './controls.tsx'
import { useStylesheet } from './dom.ts'
import { SettingsGroup } from './group.tsx'
import { RowText, ToggleRow, type ToggleControl } from './rows.tsx'
import type { BashPlusLocaleKey } from './locales.ts'

const CSS = `
.tpb-dialog.tpb-dialog{width:min(760px,100%);max-height:min(760px,100%)}
.tpb-content{min-height:0;overflow-y:auto}
.tpb-body{display:flex;flex-direction:column;gap:12px}
.tpb-body .tp-hint{overflow-wrap:anywhere}
.tpb-body textarea.tpb-editor{width:100%;min-height:240px;line-height:20px;tab-size:2}
.tpb-output{margin:0;max-height:200px;overflow:auto;padding:10px 12px;border-radius:12px;background:var(--dsw-alias-markdown-code-block);line-height:18px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-all}
.tpb-footer{flex:1;min-width:0;display:flex;align-items:center;justify-content:flex-end;gap:8px}
.tpb-notice{flex:1;min-width:0}
`

type RpcResult<T> = { ok: true; value: T } | { ok: false; message: string }

async function callRpc<T>(endpoint: string, payload: unknown): Promise<RpcResult<T>> {
  const rpc = createWebConnectionRpc()
  const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, endpoint, payload)
  if (!result.ok) return { ok: false, message: result.error.message }
  return { ok: true, value: result.value as T }
}

/**
 * One group in the Bash tab: the feature's own switch and script path, the
 * effective-script row, and the editor dialog.
 */
export function BashInitPanel(props: {
  t: (key: BashPlusLocaleKey) => string
  disabled: boolean
  /** Enable switch, rendered here instead of the generic 行为 group. */
  enable?: ToggleControl
  onToggle: (field: string, checked: boolean) => void
  onResetField: (field: string) => void
}): ReactNode {
  const { t, disabled, enable, onToggle, onResetField } = props
  const [status, setStatus] = useState<BashInitStatusValue | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<'save' | 'reset' | 'test' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<BashInitTestValue | null>(null)
  /** 有未保存改动时点关闭：先问，不直接丢。 */
  const [closeConfirm, setCloseConfirm] = useState(false)
  /** 「恢复默认」会删磁盘上的脚本文件：原地二次确认。 */
  const [resetConfirm, setResetConfirm] = useState(false)
  useStylesheet('tool-plus-bash-init', CSS)

  const refresh = useCallback(async (): Promise<BashInitStatusValue | null> => {
    const result = await callRpc<BashInitStatusValue>(BASH_INIT_STATUS_ENDPOINT, {})
    if (!result.ok) {
      setLoadError(result.message)
      return null
    }
    setLoadError(null)
    setStatus(result.value)
    return result.value
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const savedContent = status?.content ?? ''
  // The only definition of "unsaved": the draft no longer matches the bytes a
  // shell would source now. Saving/resetting updates status and draft together,
  // so the guard clears by itself after a successful write.
  const unsaved = draft !== savedContent

  const closeDialog = useCallback((): void => {
    setOpen(false)
    setCloseConfirm(false)
    setResetConfirm(false)
  }, [])

  // Esc, the 取消 button and a backdrop click all land here. With an edit in
  // flight the dialog asks first: the draft lives in React state only, so
  // closing would drop it without recovery.
  const requestClose = useCallback((): void => {
    // A request in flight owns the result: closing now would throw it away.
    if (busy !== null) return
    if (resetConfirm) {
      setResetConfirm(false)
      return
    }
    if (closeConfirm) {
      setCloseConfirm(false)
      return
    }
    if (unsaved) {
      setCloseConfirm(true)
      return
    }
    closeDialog()
  }, [busy, resetConfirm, closeConfirm, unsaved, closeDialog])

  useEffect(() => {
    if (!unsaved && closeConfirm) setCloseConfirm(false)
  }, [unsaved, closeConfirm])

  const openDialog = async (): Promise<void> => {
    // The path field can change while the row is mounted, so read the script
    // before opening: the draft must be the bytes a shell would source now,
    // not whatever the row last saw.
    const fresh = await refresh()
    setDraft(fresh?.content ?? status?.content ?? '')
    setTestResult(null)
    setNotice(null)
    setActionError(null)
    setCloseConfirm(false)
    setResetConfirm(false)
    setOpen(true)
  }

  const save = async (): Promise<void> => {
    if (busy !== null) return
    setBusy('save')
    setActionError(null)
    const result = await callRpc<BashInitStatusValue>(BASH_INIT_SAVE_ENDPOINT, { content: draft } satisfies BashInitSavePayload)
    setBusy(null)
    if (!result.ok) {
      setActionError(result.message)
      return
    }
    // The endpoint answers with the post-write state: one round trip, no
    // second read that could observe a different file.
    setLoadError(null)
    setStatus(result.value)
    setNotice(t('bashInitSaved'))
  }

  const reset = async (): Promise<void> => {
    // 确认按钮在请求期间不禁用（禁用会让它丢掉焦点），双击由这里挡住。
    if (busy !== null) return
    setBusy('reset')
    setActionError(null)
    const result = await callRpc<BashInitStatusValue>(BASH_INIT_RESET_ENDPOINT, {})
    setBusy(null)
    setResetConfirm(false)
    if (!result.ok) {
      setActionError(result.message)
      return
    }
    setLoadError(null)
    setStatus(result.value)
    setDraft(result.value.content)
    setNotice(t('bashInitResetDone'))
    setTestResult(null)
  }

  const runTest = async (): Promise<void> => {
    if (busy !== null) return
    setBusy('test')
    setActionError(null)
    const result = await callRpc<BashInitTestValue>(BASH_INIT_TEST_ENDPOINT, { content: draft } satisfies BashInitTestPayload)
    setBusy(null)
    if (!result.ok) {
      setActionError(result.message)
      return
    }
    setTestResult(result.value)
  }

  const statusText = ((): string => {
    if (loadError !== null) return loadError
    if (status === null) return t('bashInitLoading')
    if (!status.enabled) return t('bashInitStatusDisabled')
    const label = status.source === 'user' ? t('bashInitStatusUser') : t('bashInitStatusDefault')
    return label + ' · ' + status.path
  })()

  const row = (
    <SettingsGroup id="bashInit" title={t('bashInitGroup')} attention={loadError !== null || status?.lastError !== undefined}>
      {enable !== undefined
        ? <ToggleRow t={t} control={enable} disabled={disabled} onToggle={onToggle} onReset={onResetField} />
        : null}
      <div className="tp-row">
        <RowText hint={statusText} problem={loadError !== null || status?.lastError !== undefined}>
          <span className="tp-rowTitle">{t('bashInitRowTitle')}</span>
        </RowText>
        <ControlButton onClick={openDialog} disabled={status === null && loadError === null}>{t('bashInitEdit')}</ControlButton>
      </div>
    </SettingsGroup>
  )

  const question: Question | null = closeConfirm
    ? { text: t('cmdCloseHint'), yes: t('cmdCloseDiscard'), no: t('cmdCloseKeep'), onYes: closeDialog, onNo: () => setCloseConfirm(false) }
    : resetConfirm
      ? {
          text: t('bashInitResetConfirm'),
          yes: t(busy === 'reset' ? 'bashInitRunning' : 'bashInitResetConfirmYes'),
          no: t('bashInitResetKeep'),
          onYes: () => void reset(),
          onNo: () => setResetConfirm(false),
        }
      : null

  return (
    <>
      {row}
      <Modal
        open={open}
        onClose={requestClose}
        title={t('bashInitDialogTitle')}
        closeLabel={t('cmdClose')}
        className="tpb-dialog"
        contentClassName="tpb-content"
        footer={(
          <ConfirmSwap question={question} className="tpb-footer">
            {actionError !== null
              ? <p className="tp-hint tp-problem tpb-notice" role="alert">{t('bashInitFailed')}: {actionError}</p>
              : <p className="tp-hint tpb-notice" role="status" aria-live="polite">{notice}</p>}
            <ControlButton onClick={requestClose} disabled={busy !== null}>{t('bashInitCancel')}</ControlButton>
            <ControlButton onClick={() => void runTest()} disabled={busy !== null}>{t(busy === 'test' ? 'bashInitRunning' : 'bashInitRun')}</ControlButton>
            <ControlButton onClick={() => setResetConfirm(true)} disabled={busy !== null}>{t('bashInitReset')}</ControlButton>
            <ControlButton tone="primary" onClick={() => void save()} disabled={busy !== null}>{t(busy === 'save' ? 'bashInitSaving' : 'bashInitSave')}</ControlButton>
          </ConfirmSwap>
        )}
      >
        <div className="tpb-body">
          <p className="tp-hint">{t('bashInitPath')}: {status?.path ?? ''}</p>
          {status !== null && !status.enabled ? <p className="tp-hint">{t('bashInitEnableHint')}</p> : null}
          {status?.lastError ? <pre className="tpb-output tp-code">{status.lastError}</pre> : null}
          <textarea
            className="tp-field tpb-editor"
            data-code="true"
            data-modal-autofocus
            aria-label={t('bashInitDialogTitle')}
            spellCheck={false}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {testResult === null ? null : (
            <>
              <p className="tp-hint">
                {t('bashInitResultTitle')} · {testResult.timedOut ? t('bashInitTimedOut') : `exit ${testResult.exitCode ?? '-'}`} · {testResult.durationMs}ms
              </p>
              {testResult.output.trim().length > 0
                ? <pre className="tpb-output tp-code">{testResult.output}</pre>
                : <p className="tp-hint">{testResult.exitCode === 0 ? t('bashInitNoOutput') : t('bashInitNoOutputNonZero')}</p>}
            </>
          )}
        </div>
      </Modal>
    </>
  )
}
