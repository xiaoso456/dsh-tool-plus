/**
 * The command panel: every command this shell can resolve, where each one comes
 * from, and the choice of who answers to a name (the plugin's own version, the
 * system's, or an executable of the user's).
 *
 * It opens as a dialog of its own, because a list beside a detail needs more
 * room than the settings page has. The host's `Modal` owns the frame, the
 * keyboard and the focus; closing goes through `requestClose` whichever way it
 * was asked for, so an unsaved choice is never dropped without a question.
 *
 * Data is measured by the host on demand (`command/list`), never assumed; this
 * component only filters, renders and posts choices. The list is virtualized:
 * some 1300 rows of 34px with only the visible window mounted, so scrolling
 * and typing stay flat. Search filters in memory; grouping is by origin, which
 * is the same order the host sorts by.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { IconCloseOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, Modal, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import {
  COMMAND_APPLY_ENDPOINT,
  COMMAND_LIST_ENDPOINT,
  isCommandName,
  type CommandApplyValue,
  type CommandEntryValue,
  type CommandListValue,
} from '../rpc/commands.ts'
import { CommandDebugger, ShellEnvView } from './CommandDebugger.tsx'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import { COMMAND_PANEL_CSS } from './command-panel-css.ts'
import { Choices, ConfirmSwap, ControlButton } from './controls.tsx'
import { useStylesheet } from './dom.ts'
import { Reveal } from './group.tsx'
import { fill, type BashPlusLocaleKey } from './locales.ts'
import { ClippedText, useHint } from './tooltip.tsx'
import { PathPicker } from './PathPicker.tsx'

/** Locale lookup the section passes down. */
type Translate = (key: BashPlusLocaleKey) => string

/** Stride of the virtual list, group headings included; a row fills all but the gap below it. */
const ROW_H = 34
const ROW_GAP = 2

/** What a command does when the user has not overridden it. */
function defaultActiveOf(entry: CommandEntryValue): CommandEntryValue['active'] {
  if (entry.origin === 'custom') return 'custom'
  if (entry.origin === 'sys') return 'path'
  if (entry.origin === 'fn') return 'function'
  return 'builtin'
}

/** Whether this command has a plugin builtin implementation to select or restore. */
function hasBuiltin(entry: CommandEntryValue): boolean {
  return entry.origin === 'new' || entry.origin === 'omp' || entry.origin === 'bash'
}

/** Whether this command resolves to a system binary on PATH. */
function hasSystem(entry: CommandEntryValue): boolean {
  return entry.origin === 'sys' || entry.systemPath !== undefined
}

/** Whether something else of the same name is on PATH. */
function hasTwin(entry: CommandEntryValue): boolean {
  return entry.origin !== 'sys' && entry.systemPath !== undefined
}

/** Whether the user pointed this command somewhere other than its origin. */
function overridden(entry: CommandEntryValue): boolean {
  return entry.active !== defaultActiveOf(entry)
}

/** Origin → group heading, in list order. */
const GROUP_ORDER: readonly { origin: CommandEntryValue['origin']; label: BashPlusLocaleKey }[] = [
  { origin: 'custom', label: 'cmdGroupCustom' },
  { origin: 'new', label: 'cmdGroupNew' },
  { origin: 'omp', label: 'cmdGroupOmp' },
  { origin: 'bash', label: 'cmdGroupBash' },
  { origin: 'fn', label: 'cmdGroupFn' },
  { origin: 'sys', label: 'cmdGroupSys' },
]

/** Rail selection: two cross-cutting filters plus each origin. */
type Filter = 'builtin' | 'conflict' | 'all' | CommandEntryValue['origin']

/** Who answers for a command. `function` can be kept but not chosen: it is the user's own shell definition. */
type Mode = 'builtin' | 'system' | 'custom' | 'function'

/** One rendered line of the list: a group heading or a command row. */
type Row = { kind: 'group'; key: string; label: string; count: number } | { kind: 'item'; entry: CommandEntryValue }

/** Where a command comes from, whoever answers for it now. */
function originLabel(t: Translate, origin: CommandEntryValue['origin']): string {
  return t(origin === 'custom' ? 'cmdGroupCustom' : origin === 'new' ? 'cmdGroupNew' : origin === 'omp' ? 'cmdGroupOmp' : origin === 'bash' ? 'cmdGroupBash' : origin === 'fn' ? 'cmdGroupFn' : 'cmdGroupSys')
}

/** Effective-state label shown in the detail. */
function activeLabel(t: Translate, entry: CommandEntryValue): string {
  return t(
    entry.active === 'custom' ? 'cmdActiveCustom'
      : entry.active === 'system' ? 'cmdActiveSystem'
        : entry.active === 'function' ? 'cmdActiveFunction'
          : entry.active === 'path' ? 'cmdActivePath'
            : 'cmdActiveBuiltin',
  )
}

/** Where this row is implemented, shown under the name. */
function implPathOf(entry: CommandEntryValue): string {
  if (entry.origin === 'new') return '@xiaoso/dsh-tool-plus-cmds'
  if (entry.origin === 'omp') return '@oh-my-pi/pi-natives (crates/builtins/src)'
  if (entry.origin === 'bash') return '@oh-my-pi/pi-natives (crates/shell/src/builtins)'
  if (entry.origin === 'custom') return entry.customPath ?? ''
  if (entry.origin === 'fn') return '~/.bashrc'
  return entry.systemPath ?? 'PATH'
}

/** Which source answers for this command right now, as the selector shows it. */
function modeOf(entry: CommandEntryValue): Mode {
  if (entry.active === 'custom') return 'custom'
  if (entry.active === 'system' || entry.active === 'path') return 'system'
  if (entry.active === 'function') return 'function'
  return 'builtin'
}

/** One-line provenance for the detail header; the full path shows on hover. */
function shortPathOf(entry: CommandEntryValue): string {
  if (entry.origin === 'custom') return entry.customPath ?? ''
  if (entry.origin === 'sys') return entry.systemPath ?? 'PATH'
  if (entry.origin === 'fn') return '~/.bashrc'
  if (entry.origin === 'new') return '@xiaoso/dsh-tool-plus-cmds'
  if (entry.origin === 'omp') return 'omp-builtins'
  return 'omp-shell'
}

/** One line of the detail: what it is about, and the value beside it. */
function FormRow(props: { label: string; htmlFor?: string; className?: string; children: ReactNode }): ReactNode {
  const { label, htmlFor, className, children } = props
  return (
    <div className={className === undefined ? 'tpc-formRow' : 'tpc-formRow ' + className}>
      {htmlFor === undefined ? <span className="tpc-label">{label}</span> : <label className="tpc-label" htmlFor={htmlFor}>{label}</label>}
      <div className="tpc-value">{children}</div>
    </div>
  )
}

/** An executable typed or picked from disk. */
function PathField(props: { t: Translate; id: string; value: string; placeholder: string; onChange: (value: string) => void; onBrowse: () => void }): ReactNode {
  const { t, id, value, placeholder, onChange, onBrowse } = props
  return (
    <>
      <input id={id} className="tp-field" data-code="true" value={value} spellCheck={false} placeholder={placeholder} onChange={event => onChange(event.target.value)} />
      <ControlButton onClick={onBrowse}>{t('cmdPathBrowse')}</ControlButton>
      <span className="tp-hint">{t('cmdPathHint')}</span>
    </>
  )
}

function RescanIcon(props: { t: Translate; scanning: boolean; onClick: () => void }): ReactNode {
  const { t, scanning, onClick } = props
  const { anchor, card } = useHint(t('cmdScanShort'))
  return (
    <>
      <button type="button" className="tp-iconButton" aria-label={t('cmdScanShort')} disabled={scanning} onClick={onClick} {...anchor}><IconRefreshOutlineRegular size={14} /></button>
      {card}
    </>
  )
}

/**
 * Render the command panel.
 * @param props.t - locale lookup.
 * @param props.writable - whether this deployment can save (no profile editor → read-only).
 * @param props.onClose - unmount the panel.
 */
export function CommandPanel(props: { t: Translate; writable: boolean; onClose: () => void }): ReactNode {
  const { t, writable, onClose } = props
  useStylesheet('tool-plus-commands', COMMAND_PANEL_CSS)

  const [catalog, setCatalog] = useState<CommandListValue | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('builtin')
  const [selected, setSelected] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('builtin')
  const [customPath, setCustomPath] = useState('')
  const [saving, setSaving] = useState(false)
  /** What was just done; it goes away by itself. `seq` lets the same text show again. */
  const [notice, setNotice] = useState<{ text: string; seq: number } | null>(null)
  /** Why the last save failed; it stays until the next attempt, so it cannot be missed. */
  const [saveError, setSaveError] = useState<string | null>(null)
  const [envOpen, setEnvOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addPath, setAddPath] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  /** 文件浏览弹窗开给哪个路径字段；null 表示没开。 */
  const [pickerFor, setPickerFor] = useState<'detail' | 'add' | null>(null)
  const [removeConfirm, setRemoveConfirm] = useState(false)
  const [closeConfirm, setCloseConfirm] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(420)
  const listRef = useRef<HTMLDivElement | null>(null)
  const addNameRef = useRef<HTMLInputElement | null>(null)
  const promptRef = useRef<HTMLTextAreaElement | null>(null)

  const announce = useCallback((text: string): void => {
    setNotice(previous => ({ text, seq: (previous?.seq ?? 0) + 1 }))
  }, [])

  const scan = useCallback(async (refresh: boolean): Promise<void> => {
    setScanning(true)
    setLoadError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_LIST_ENDPOINT, refresh ? { refresh: true } : {})
      if (!result.ok) {
        setLoadError(result.error.message)
        return
      }
      const value = result.value as CommandListValue
      setCatalog(value)
      setSelected(current => {
        if (current !== null && value.entries.some(entry => entry.name === current)) return current
        return value.entries[0]?.name ?? null
      })
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setScanning(false)
    }
  }, [])

  useEffect(() => {
    void scan(false)
  }, [scan])

  useEffect(() => {
    if (addOpen) addNameRef.current?.focus()
  }, [addOpen])

  useEffect(() => {
    const node = listRef.current
    if (node === null) return
    // The shell environment hides the list; a hidden list keeps its last window.
    const measure = (): void => { if (node.clientHeight > 0) setViewport(node.clientHeight) }
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    measure()
    return () => observer.disconnect()
  }, [])

  const entries = catalog?.entries ?? []
  const counts = catalog?.counts

  const originCounts = useMemo(() => {
    const out: Record<CommandEntryValue['origin'], number> = { custom: 0, new: 0, omp: 0, bash: 0, fn: 0, sys: 0 }
    for (const entry of entries) out[entry.origin] += 1
    return out
  }, [entries])

  const conflictCount = useMemo(() => entries.filter(hasTwin).length, [entries])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return entries.filter(entry => {
      if (filter === 'builtin' && !hasBuiltin(entry)) return false
      if (filter === 'conflict' && !hasTwin(entry)) return false
      if (filter !== 'all' && filter !== 'builtin' && filter !== 'conflict' && entry.origin !== filter) return false
      if (needle.length === 0) return true
      return entry.name.toLowerCase().includes(needle)
    })
  }, [entries, filter, q])

  // Keep the detail in sync with what the list shows: a filter or query that
  // hides the current row would otherwise leave an invisible selection.
  useEffect(() => {
    if (filtered.length === 0) {
      setSelected(null)
      return
    }
    if (selected !== null && filtered.some(entry => entry.name === selected)) return
    setSelected(filtered[0].name)
  }, [filtered, selected])

  // Filtering replaces the row set under a virtual window that keeps its own
  // scroll offset: without this the offset outlives the rows and the selected
  // command sits hundreds of pixels below the fold (82/82 frames off-screen).
  useLayoutEffect(() => {
    const node = listRef.current
    if (node !== null && node.scrollTop !== 0) node.scrollTop = 0
    setScrollTop(0)
  }, [filter, q])

  const emptyText = q.trim().length > 0
    ? fill(t('cmdEmptyQuery'), { q: q.trim() })
    : filter === 'custom' ? t('cmdEmptyCustom')
      : filter === 'conflict' ? t('cmdEmptyConflict')
        : t('cmdEmptyFilter')

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    for (const group of GROUP_ORDER) {
      const items = filtered.filter(entry => entry.origin === group.origin)
      if (items.length === 0) continue
      out.push({ kind: 'group', key: group.origin, label: t(group.label), count: items.length })
      for (const entry of items) out.push({ kind: 'item', entry })
    }
    return out
  }, [filtered, t])

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 8)
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW_H) + 8)
  const window_ = rows.slice(start, end)
  /** The group whose rows are at the top of the view: its heading stays there. */
  const stuck = rows.slice(0, Math.floor(scrollTop / ROW_H) + 1).findLast(row => row.kind === 'group')

  const selectedEntry = entries.find(entry => entry.name === selected) ?? null

  // Keep the selected row physically visible: keyboard selection, a fresh scan
  // and a filter change all move the highlight without touching scrollTop.
  useLayoutEffect(() => {
    const node = listRef.current
    if (node === null || selected === null) return
    const index = rows.findIndex(row => row.kind === 'item' && row.entry.name === selected)
    if (index < 0) return
    const top = index * ROW_H
    const bottom = top + ROW_H
    // The heading that stays at the top covers one row.
    if (top - ROW_H < node.scrollTop) {
      node.scrollTop = top - ROW_H
      setScrollTop(node.scrollTop)
      return
    }
    const visibleBottom = node.scrollTop + node.clientHeight
    if (bottom > visibleBottom) {
      const next = Math.max(0, bottom - node.clientHeight)
      node.scrollTop = next
      setScrollTop(next)
    }
  }, [selected, rows])

  const lastSelected = useRef<string | null>(null)
  // 绘制前回填：放在 useEffect 里时会先画一帧「新命令 + 旧模式」，详情区看得见地
  // 跳一下（实测 1 帧、88px）。
  useLayoutEffect(() => {
    if (selectedEntry === null) return
    // A rescan after saving replaces the entries array under the same name: the
    // per-command draft must follow that fresh state, otherwise "恢复默认"
    // leaves the segment on the old choice and 保存 stays lit for nothing.
    // Only the transient bits (question, error) are keyed to the name.
    if (lastSelected.current !== selectedEntry.name) {
      lastSelected.current = selectedEntry.name
      setRemoveConfirm(false)
      setSaveError(null)
    }
    setMode(modeOf(selectedEntry))
    setCustomPath(selectedEntry.customPath ?? '')
  }, [selectedEntry])

  const apply = useCallback(async (name: string, nextMode: 'builtin' | 'system' | 'custom', path?: string): Promise<boolean> => {
    setSaving(true)
    setSaveError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_APPLY_ENDPOINT, {
        name,
        mode: nextMode,
        ...(path === undefined ? {} : { path }),
      })
      if (!result.ok) {
        setSaveError(fill(t('cmdSaveFailed'), { reason: result.error.message }))
        return false
      }
      const value = result.value as CommandApplyValue
      if (!value.ok) {
        setSaveError(fill(t('cmdSaveFailed'), { reason: value.message ?? '' }))
        return false
      }
      // Nothing was written: no rescan, no confirmation. Re-probing 1337
      // commands for a click that changes nothing is the bug this guards.
      if (value.changed === false) return true
      await scan(true)
      announce(nextMode === 'builtin' ? t('cmdResetDone') : t('cmdSaved'))
      return true
    } catch (error) {
      setSaveError(fill(t('cmdSaveFailed'), { reason: error instanceof Error ? error.message : String(error) }))
      return false
    } finally {
      setSaving(false)
    }
  }, [announce, scan, t])

  const onListKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (rows.length === 0) return
    const items = rows.flatMap(row => (row.kind === 'item' ? [row.entry.name] : []))
    if (items.length === 0) return
    const at = selected === null ? -1 : items.indexOf(selected)
    let next: string | null = null
    if (event.key === 'ArrowDown') next = items[Math.min(items.length - 1, at + 1)]
    else if (event.key === 'ArrowUp') next = items[Math.max(0, at - 1)]
    else if (event.key === 'Home') next = items[0]
    else if (event.key === 'End') next = items[items.length - 1]
    else if (event.key === 'Enter' && selected !== null) {
      event.preventDefault()
      const prompt = promptRef.current
      prompt?.focus()
      prompt?.setSelectionRange(prompt.value.length, prompt.value.length)
      return
    }
    if (next === null) return
    event.preventDefault()
    setAddOpen(false)
    setAddError(null)
    setSelected(next)
  }, [rows, selected])

  // Mirrors the state the 保存 button reads: the segment no longer matches what
  // the host has stored, so leaving now would silently drop the choice.
  const dirty = selectedEntry !== null
    && (mode !== modeOf(selectedEntry) || (mode === 'custom' && customPath.trim() !== (selectedEntry.customPath ?? '')))
  const draftDirty = addOpen && (addName.trim().length > 0 || addPath.trim().length > 0)
  const unsaved = dirty || draftDirty

  // Esc, the close button and a click beside the dialog all land here: with an
  // edit in flight the dialog asks first, because the choice and the path are
  // not persisted until 保存 and there is no draft recovery behind them.
  // Asking twice takes the question back.
  const requestClose = (): void => {
    if (unsaved) setCloseConfirm(current => !current)
    else onClose()
  }

  useEffect(() => {
    if (!unsaved && closeConfirm) setCloseConfirm(false)
  }, [unsaved, closeConfirm])

  const openAdd = useCallback((): void => {
    setAddName('')
    setAddPath('')
    setAddError(null)
    setAddOpen(true)
  }, [])

  const cancelAdd = useCallback((): void => {
    setAddOpen(false)
    setAddError(null)
  }, [])

  const addCustom = useCallback(async (): Promise<void> => {
    const name = addName.trim()
    const path = addPath.trim()
    if (name.length === 0 || path.length === 0) {
      setAddError(t('cmdAddRequired'))
      return
    }
    if (!isCommandName(name)) {
      setAddError(t('cmdAddInvalidName'))
      return
    }
    if (entries.some(entry => entry.name === name)) {
      setAddError(t('cmdAddDuplicate'))
      return
    }
    const ok = await apply(name, 'custom', path)
    if (!ok) return
    setAddOpen(false)
    setAddError(null)
    setAddName('')
    setAddPath('')
    setFilter('all')
    setQ('')
    setSelected(name)
    announce(fill(t('cmdAdded'), { name }))
  }, [addName, addPath, announce, apply, entries, t])

  const removeCustom = useCallback(async (name: string): Promise<void> => {
    const ok = await apply(name, 'builtin')
    if (!ok) return
    setRemoveConfirm(false)
    announce(fill(t('cmdRemoved'), { name }))
  }, [announce, apply, t])

  const railGroups: { title: string; items: { key: Filter; label: string; count: number }[] }[] = [
    {
      title: t('cmdRailFilter'),
      items: [
        { key: 'builtin', label: t('cmdFilterBuiltin'), count: counts?.builtin ?? 0 },
        { key: 'conflict', label: t('cmdFilterConflict'), count: conflictCount },
        { key: 'all', label: t('cmdFilterAll'), count: counts?.total ?? 0 },
      ],
    },
    {
      title: t('cmdRailOrigin'),
      items: GROUP_ORDER.map(group => ({ key: group.origin, label: t(group.label), count: originCounts[group.origin] })),
    },
  ]

  const choices = selectedEntry === null ? [] : [
    ...(hasBuiltin(selectedEntry) ? [{ value: 'builtin' as const, label: t('cmdModeBuiltin') }] : []),
    ...(selectedEntry.origin === 'fn' ? [{ value: 'function' as const, label: t('cmdActiveFunction'), disabled: modeOf(selectedEntry) !== 'function' }] : []),
    { value: 'system' as const, label: t('cmdModeSystem'), disabled: !hasSystem(selectedEntry), title: hasSystem(selectedEntry) ? undefined : t('cmdNoSystemTwin') },
    { value: 'custom' as const, label: t('cmdModeCustom') },
  ]

  const problem = (text: string | null): ReactNode => text === null ? null : <p className="tp-hint tp-problem" role="alert">{text}</p>

  const rail = (
    <div className="tpc-rail" role="group" aria-label={t('cmdRailFilter')}>
      <div className="tpc-top"><h2 className="tpc-title">{t('cmdPanelTitle')}</h2></div>
      {railGroups.map(group => (
        <div className="tpc-railGroup" key={group.title}>
          <span className="tp-hint tpc-railTitle">{group.title}</span>
          {group.items.map(item => (
            <button key={item.key} type="button" className="tpc-item" aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
              {item.label}<span className="tp-hint tpc-count">{catalog === null ? '' : item.count}</span>
            </button>
          ))}
        </div>
      ))}
      <div className="tpc-foot">
        {/* Without a list the reason stands in its place; with one, it must not pass for a fresh one. */}
        {!scanning && catalog !== null && loadError !== null
          ? <span className="tpc-scanError" role="alert"><ClippedText className="tp-hint tp-problem" text={fill(t('cmdFailed'), { reason: loadError })} /></span>
          : (
            <span className="tp-hint">
              {scanning ? t('cmdScanningShort') : catalog === null ? '' : fill(t('cmdScanMeta'), { count: catalog.counts.total, ms: catalog.scanMs })}
            </span>
          )}
        <RescanIcon t={t} scanning={scanning} onClick={() => { void scan(true) }} />
      </div>
    </div>
  )

  const select = (name: string): void => {
    setAddOpen(false)
    setAddError(null)
    setSelected(name)
  }

  const groupLine = (row: Row & { kind: 'group' }): ReactNode => <>{row.label}<span className="tpc-count">{row.count}</span></>

  const list = (
    <div className="tpc-listCol">
      <div className="tpc-top">
        <div className="tpc-search">
          <IconSearchOutlineRegular size={14} />
          <input
            className="tp-field"
            data-modal-autofocus
            value={q}
            placeholder={t('cmdSearchShort')}
            spellCheck={false}
            onChange={event => setQ(event.target.value)}
            aria-label={t('cmdSearch')}
          />
        </div>
      </div>
      <div
        className="tpc-list"
        ref={listRef}
        onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
        onKeyDown={onListKeyDown}
        tabIndex={0}
        role="listbox"
        aria-activedescendant={selected === null ? undefined : 'tpc-opt-' + selected}
        aria-label={t('cmdTitle')}
      >
        {catalog === null
          ? loadError === null
            ? <div className="tp-hint tpc-empty">{t('cmdLoading')}</div>
            : (
              <div className="tp-hint tpc-empty">
                {fill(t('cmdFailed'), { reason: loadError })}
                <ControlButton disabled={scanning} onClick={() => { void scan(true) }}>{t('cmdScanShort')}</ControlButton>
              </div>
            )
          : rows.length === 0
            ? (
              <div className="tp-hint tpc-empty">
                {emptyText}
                {q.trim().length > 0 ? <ControlButton onClick={() => setQ('')}>{t('cmdEmptyClear')}</ControlButton> : null}
              </div>
            )
            : (
              // key 跟着筛选走：换筛选时这层重挂，播一次淡入；搜索输入不
              // 动 key，逐字过滤不会一直闪。
              <div key={filter} className="tpc-rows" style={{ height: rows.length * ROW_H }}>
                {stuck?.kind === 'group' ? <div className="tpc-group tp-hint" data-stuck="true" aria-hidden="true" style={{ height: ROW_H }}>{groupLine(stuck)}</div> : null}
                {window_.map((row, index) => {
                  const top = (start + index) * ROW_H
                  if (row.kind === 'group') {
                    return <div key={'g-' + row.key} className="tpc-group tp-hint" style={{ top, height: ROW_H }}>{groupLine(row)}</div>
                  }
                  const { entry } = row
                  return (
                    <div
                      key={entry.name}
                      id={'tpc-opt-' + entry.name}
                      className="tpc-item tpc-row"
                      role="option"
                      aria-selected={!addOpen && entry.name === selected}
                      style={{ top, height: ROW_H - ROW_GAP }}
                      onClick={() => select(entry.name)}
                    >
                      <ClippedText className="tpc-rowName tp-code" text={entry.name} />
                      {overridden(entry) ? <Tag tone="info">{t(entry.active === 'custom' ? 'cmdRowCustom' : 'cmdRowSystem')}</Tag> : null}
                    </div>
                  )
                })}
              </div>
            )}
      </div>
      <div className="tpc-foot">
        <button type="button" className="tpc-item" data-open={addOpen ? 'true' : undefined} disabled={!writable} onClick={openAdd}><IconPlusOutlineRegular size={14} />{t('cmdAdd')}</button>
      </div>
    </div>
  )

  const addForm = (
    <div className="tpc-add">
      {problem(addError ?? saveError)}
      <FormRow label={t('cmdAddName')} htmlFor="tpc-addName">
        <input
          id="tpc-addName"
          ref={addNameRef}
          className="tp-field"
          data-code="true"
          value={addName}
          spellCheck={false}
          placeholder="z7"
          onChange={event => { setAddName(event.target.value); setAddError(null) }}
        />
        <span className="tp-hint">{t('cmdAddNameHint')}</span>
      </FormRow>
      <FormRow label={t('cmdPathLabel')} htmlFor="tpc-addPath">
        <PathField t={t} id="tpc-addPath" value={addPath} placeholder="D:/tools/7z.exe" onChange={(value) => { setAddPath(value); setAddError(null) }} onBrowse={() => setPickerFor('add')} />
      </FormRow>
      <div className="tpc-apply">
        <span className="tp-hint">{t('cmdAddNoteWhere')}</span>
        <div className="tpc-actions">
          <ControlButton disabled={saving} onClick={cancelAdd}>{t('cmdAddCancel')}</ControlButton>
          <ControlButton tone="primary" disabled={!writable || saving} onClick={() => { void addCustom() }}>{t(saving ? 'cmdSaving' : 'cmdAddSubmit')}</ControlButton>
        </div>
      </div>
    </div>
  )

  /** The system's program of this name, and whether it is the one that runs. */
  const twinOf = (entry: CommandEntryValue): ReactNode => {
    if (entry.systemPath === undefined) return <span className="tp-hint">{t('cmdNoShadow')}</span>
    const on = modeOf(entry) === 'system'
    return (
      <>
        <code className="tp-code" data-on={on}>{entry.systemPath}</code>
        {on ? <Tag tone="success">{t('cmdActive')}</Tag>
          : mode === 'system' ? <Tag tone="info">{t('cmdTwinNext')}</Tag>
            : <Tag tone="neutral">{t('cmdTwinOff')}</Tag>}
      </>
    )
  }

  const detailOf = (entry: CommandEntryValue): ReactNode => (
    <>
      {problem(saveError)}
      <FormRow label={t('cmdUse')}>
        <Choices label={t('cmdUse')} value={mode} options={choices} onChange={setMode} disabled={!writable || saving} />
        {entry.origin === 'custom' ? <span className="tp-hint">{t('cmdCustomNoBuiltin')}</span> : null}
      </FormRow>
      <div>
        <Reveal open={mode === 'custom'}>
          <FormRow label={t('cmdPathLabel')} htmlFor="tpc-customPath" className="tpc-ownPath">
            <PathField t={t} id="tpc-customPath" value={customPath} placeholder="D:/tools/zip.exe" onChange={setCustomPath} onBrowse={() => setPickerFor('detail')} />
          </FormRow>
        </Reveal>
        <FormRow label={t('cmdActive')}>
          <span className="tp-dot" data-tone="ok" />{activeLabel(t, entry)}
          {entry.active === 'custom' && entry.customPath !== undefined ? <code className="tp-code">{entry.customPath}</code> : null}
        </FormRow>
        {entry.origin !== 'sys' || overridden(entry) ? <FormRow label={t('cmdShadow')}>{twinOf(entry)}</FormRow> : null}
        <div className="tpc-apply">
          <span className="tp-hint">{t(mode === 'system' && !hasSystem(entry) ? 'cmdNoSystemTwin' : 'cmdImpactHint')}</span>
          <ConfirmSwap
            className="tpc-actions"
            question={!removeConfirm ? null : {
              text: fill(t('cmdRemoveHint'), { name: entry.name }),
              yes: fill(t('cmdRemoveConfirm'), { name: entry.name }),
              no: t('cmdAddCancel'),
              onYes: () => { void removeCustom(entry.name) },
              onNo: () => setRemoveConfirm(false),
            }}
          >
            {entry.origin === 'custom'
              ? <ControlButton disabled={!writable || saving} onClick={() => setRemoveConfirm(true)}>{t('cmdRemove')}</ControlButton>
              : overridden(entry)
                ? <ControlButton disabled={!writable || saving} onClick={() => { void apply(entry.name, 'builtin') }}>{t('cmdReset')}</ControlButton>
                : null}
            {/* Nothing to save, no button: its place in the row is kept, so nothing moves when it comes. */}
            {dirty ? (
              <ControlButton
                tone="primary"
                disabled={!writable || saving || mode === 'function' || (mode === 'custom' && customPath.trim().length === 0) || (mode === 'system' && !hasSystem(entry)) || (mode === 'builtin' && !hasBuiltin(entry))}
                onClick={() => { if (mode !== 'function') void apply(entry.name, mode, mode === 'custom' ? customPath.trim() : undefined) }}
              >
                {t(saving ? 'cmdSaving' : 'cmdSave')}
              </ControlButton>
            ) : null}
          </ConfirmSwap>
        </div>
      </div>
      <CommandDebugger t={t} entry={entry} activeName={activeLabel(t, entry)} promptRef={promptRef} />
    </>
  )

  const who = addOpen
    ? <><h3 className="tpc-name">{t('cmdAddTitle')}</h3><span className="tp-hint tpc-path">{t('cmdAddIntro')}</span></>
    : selectedEntry === null ? null
      : (
        <>
          <h3 className="tpc-name tp-code">{selectedEntry.name}</h3>
          <ClippedText className="tp-hint tpc-path" always text={implPathOf(selectedEntry)}>{originLabel(t, selectedEntry.origin)} · {shortPathOf(selectedEntry)}</ClippedText>
        </>
      )

  /** What the dialog offers whichever page is open, at its top right. */
  const dialogActions = (
    <ConfirmSwap
      className="tpc-actions"
      question={!closeConfirm ? null : {
        text: t('cmdCloseHint'),
        yes: t('cmdCloseDiscard'),
        no: t('cmdCloseKeep'),
        onYes: onClose,
        onNo: () => setCloseConfirm(false),
      }}
    >
      <ControlButton onClick={() => setEnvOpen(current => !current)}>{t(envOpen ? 'cmdEnvBack' : 'cmdEnvBtn')}</ControlButton>
      <button type="button" className="tp-iconButton" aria-label={t('cmdClose')} onClick={requestClose}><IconCloseOutlineRegular size={14} /></button>
    </ConfirmSwap>
  )

  return (
    <Modal open headless onClose={requestClose} title={t('cmdPanelTitle')} className="tpc-dialog">
      {envOpen ? <ShellEnvView t={t} actions={dialogActions} /> : null}
      {/* Hidden, not unmounted: the scroll position and the last trial run are still there on return. */}
      <div className="tpc-surface" hidden={envOpen}>
        {rail}
        {list}
        <div className="tpc-detail">
          <div className="tpc-top"><div className="tpc-who">{who}</div>{envOpen ? null : dialogActions}</div>
          {/* key 挂在命令名上：换一行时整块重挂，不可能再露出上一行的模式、路径和输出。 */}
          <div className="tpc-body" key={addOpen ? undefined : selectedEntry?.name}>
            {addOpen ? addForm
              : selectedEntry === null ? <div className="tp-hint tpc-empty">{t('cmdPickOne')}</div>
                : detailOf(selectedEntry)}
          </div>
        </div>
      </div>
      {/* 常驻挂载、用 open 开关：Modal 关闭后归还焦点靠它自己的 layout effect 收尾。 */}
      <PathPicker
        t={t}
        open={pickerFor !== null}
        startAt={pickerFor === 'add' ? addPath : customPath}
        onPick={(picked) => {
          if (pickerFor === 'add') {
            setAddPath(picked)
            setAddError(null)
          } else {
            setCustomPath(picked)
          }
          setPickerFor(null)
        }}
        onRequestClose={() => setPickerFor(null)}
      />
      {notice === null ? null : <Toast key={notice.seq} text={notice.text} tone="success" onDone={() => setNotice(null)} />}
    </Modal>
  )
}
