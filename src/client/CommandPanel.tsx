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

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { IconCloseOutlineRegular, Modal, SegmentedControl, Tag, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import {
  COMMAND_APPLY_ENDPOINT,
  COMMAND_LIST_ENDPOINT,
  COMMAND_PROBE_ENDPOINT,
  type CommandApplyValue,
  type CommandEntryValue,
  type CommandListValue,
  type CommandProbeValue,
} from '../rpc/commands.ts'
import { CommandDebugger, ShellEnvView } from './CommandDebugger.tsx'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import { COMMAND_PANEL_CSS } from './command-panel-css.ts'
import { ConfirmSwap, ControlButton } from './controls.tsx'
import { useInert, useStylesheet } from './dom.ts'
import { fill, type BashPlusLocaleKey } from './locales.ts'
import { ClippedText } from './tooltip.tsx'
import { PathPicker } from './PathPicker.tsx'

/** Locale lookup the section passes down. */
type Translate = (key: BashPlusLocaleKey) => string

/** Row height of the virtual list; group headers use the same stride. */
const ROW_H = 34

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
    || (entry.origin === 'sys' && entry.active === 'system')
}

/** Whether this command resolves to a system binary on PATH. */
function hasSystem(entry: CommandEntryValue): boolean {
  return entry.origin === 'sys' || entry.systemPath !== undefined
}

/** Whether this command runs the way its origin implies, or was pointed elsewhere. */
function overridden(entry: CommandEntryValue): boolean {
  return entry.active !== defaultActiveOf(entry) || entry.customPath !== undefined
}

/** Origin → group heading and note suffix. */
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

/**
 * 高度未知的折叠容器：外层跑 grid-template-rows，内层 overflow:hidden 让内容跟着
 * 收；收起时整棵子树 `inert`，Tab 与读屏都进不去。
 */
function Collapse(props: { open: boolean; children: ReactNode }): ReactNode {
  const { open, children } = props
  const ref = useRef<HTMLDivElement | null>(null)
  useInert(ref, !open)
  return (
    <div ref={ref} className="tpc-collapse" data-open={open ? 'true' : 'false'} aria-hidden={open ? undefined : true}>
      <div>{children}</div>
    </div>
  )
}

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
  const [probeResult, setProbeResult] = useState<CommandProbeValue | null>(null)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [probing, setProbing] = useState(false)
  const [envOpen, setEnvOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [addName, setAddName] = useState('')
  const [addPath, setAddPath] = useState('')
  const [addError, setAddError] = useState<string | null>(null)
  /** 文件浏览弹窗开给哪个路径字段；null 表示没开。 */
  const [pickerFor, setPickerFor] = useState<'detail' | 'add' | null>(null)
  const [removeConfirm, setRemoveConfirm] = useState(false)
  const [closeConfirm, setCloseConfirm] = useState(false)
  const sourceId = useId()
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(420)
  const listRef = useRef<HTMLDivElement | null>(null)
  const addNameRef = useRef<HTMLInputElement | null>(null)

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

  const conflictCount = useMemo(() => entries.filter(entry => (entry.origin !== 'sys' || entry.active === 'system') && entry.systemPath !== undefined).length, [entries])

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return entries.filter(entry => {
      if (filter === 'builtin' && entry.origin !== 'new' && entry.origin !== 'omp' && entry.origin !== 'bash') return false
      if (filter === 'conflict' && ((entry.origin === 'sys' && entry.active !== 'system') || entry.systemPath === undefined)) return false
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
    if (top < node.scrollTop) {
      node.scrollTop = top
      setScrollTop(top)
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
    // Only the transient bits (probe, question, error) are keyed to the name.
    if (lastSelected.current !== selectedEntry.name) {
      lastSelected.current = selectedEntry.name
      setProbeResult(null)
      setProbeError(null)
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

  const runProbe = useCallback(async (): Promise<void> => {
    if (selected === null) return
    setProbing(true)
    setProbeResult(null)
    setProbeError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_PROBE_ENDPOINT, { name: selected })
      if (!result.ok) {
        setProbeError(fill(t('cmdSaveFailed'), { reason: result.error.message }))
        return
      }
      setProbeResult(result.value as CommandProbeValue)
    } catch (error) {
      setProbeError(error instanceof Error ? error.message : String(error))
    } finally {
      setProbing(false)
    }
  }, [selected, t])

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
      void runProbe()
      return
    }
    if (next === null) return
    event.preventDefault()
    setAddOpen(false)
    setAddError(null)
    setSelected(next)
  }, [rows, selected, runProbe])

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
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name)) {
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

  const nextLabel = selectedEntry === null ? ''
    : mode === 'custom' ? (customPath.trim().length > 0 ? customPath.trim() : t('cmdModeCustom'))
      : mode === 'system' ? (selectedEntry.systemPath ?? t('cmdModeSystem'))
        : mode === 'function' ? t('cmdActiveFunction')
          : t('cmdModeBuiltin')

  const choices = selectedEntry === null ? [] : [
    ...(hasBuiltin(selectedEntry) ? [{ value: 'builtin' as const, label: t('cmdModeBuiltin') }] : []),
    ...(selectedEntry.origin === 'fn' ? [{ value: 'function' as const, label: t('cmdActiveFunction'), disabled: modeOf(selectedEntry) !== 'function' }] : []),
    { value: 'system' as const, label: t('cmdModeSystem'), disabled: !hasSystem(selectedEntry), title: hasSystem(selectedEntry) ? undefined : t('cmdNoSystemTwin') },
    { value: 'custom' as const, label: t('cmdModeCustom') },
  ]

  const problem = (text: string | null): ReactNode => text === null ? null : <p className="tp-hint tp-problem" role="alert">{text}</p>

  const rail = (
    <div className="tpc-rail" role="group" aria-label={t('cmdRailFilter')}>
      {railGroups.map(group => (
        <div className="tpc-railGroup" key={group.title}>
          <span className="tp-hint tpc-railTitle">{group.title}</span>
          {group.items.map(item => (
            <button key={item.key} type="button" className="tpc-railItem" aria-pressed={filter === item.key} onClick={() => setFilter(item.key)}>
              {item.label}<span className="tpc-count">{catalog === null ? '' : item.count}</span>
            </button>
          ))}
        </div>
      ))}
      <p className="tp-hint tpc-railFoot">
        {catalog !== null ? fill(t('cmdScanMeta'), { count: catalog.counts.total, ms: catalog.scanMs })
          : loadError === null ? t('cmdLoading')
            : fill(t('cmdFailed'), { reason: loadError })}
      </p>
    </div>
  )

  const rescan = <ControlButton disabled={scanning} onClick={() => { void scan(true) }}>{t(scanning ? 'cmdScanningShort' : 'cmdScanShort')}</ControlButton>

  const list = (
    <div className="tpc-listCol">
      <div className="tpc-listHead">
        <input
          className="tp-field"
          data-modal-autofocus
          value={q}
          placeholder={t('cmdSearchShort')}
          spellCheck={false}
          onChange={event => setQ(event.target.value)}
          aria-label={t('cmdSearch')}
        />
        {rescan}
      </div>
      <button type="button" className="tpc-addRow" data-open={addOpen ? 'true' : undefined} disabled={!writable} onClick={openAdd}>{t('cmdAdd')}</button>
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
            : <div className="tp-hint tpc-empty">{fill(t('cmdFailed'), { reason: loadError })}{rescan}</div>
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
                {window_.map((row, index) => {
                  const style = { top: (start + index) * ROW_H, height: ROW_H }
                  if (row.kind === 'group') {
                    return (
                      <div key={'g-' + row.key} className="tpc-line tp-hint" style={style}>
                        {row.label}<span className="tpc-count">{row.count}</span>
                      </div>
                    )
                  }
                  const { entry } = row
                  return (
                    <div
                      key={entry.name}
                      id={'tpc-opt-' + entry.name}
                      className="tpc-line tpc-row"
                      role="option"
                      aria-selected={!addOpen && entry.name === selected}
                      style={style}
                      onClick={() => { setAddOpen(false); setAddError(null); setSelected(entry.name) }}
                    >
                      <ClippedText className="tpc-rowName tp-code" text={entry.name} />
                      {overridden(entry) ? <span className="tp-dot" data-tone="info" aria-label={t('cmdOverridden')} role="img" /> : null}
                    </div>
                  )
                })}
              </div>
            )}
      </div>
    </div>
  )

  const addForm = (
    <>
      <div className="tpc-detailHead">
        <div className="tpc-who">
          <h3 className="tpc-name">{t('cmdAddTitle')}</h3>
          <p className="tp-hint">{t('cmdAddIntro')}</p>
        </div>
        <div className="tpc-actions">
          <ControlButton disabled={saving} onClick={cancelAdd}>{t('cmdAddCancel')}</ControlButton>
          <ControlButton tone="primary" disabled={!writable || saving} onClick={() => { void addCustom() }}>{t(saving ? 'cmdSaving' : 'cmdAddSubmit')}</ControlButton>
        </div>
      </div>
      <div className="tpc-body">
        {problem(addError ?? saveError)}
        <div className="tpc-stack">
          <label className="tpc-label" htmlFor="tpc-addName">{t('cmdAddName')}</label>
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
        </div>
        <div className="tpc-stack">
          <label className="tpc-label" htmlFor="tpc-addPath">{t('cmdAddPath')}</label>
          <div className="tpc-pathRow">
            <input
              id="tpc-addPath"
              className="tp-field"
              data-code="true"
              value={addPath}
              spellCheck={false}
              placeholder="D:/tools/7z.exe"
              onChange={event => { setAddPath(event.target.value); setAddError(null) }}
            />
            <ControlButton onClick={() => setPickerFor('add')}>{t('cmdPathBrowse')}</ControlButton>
          </div>
          <span className="tp-hint">{t('cmdPathHint')}</span>
        </div>
        <p className="tp-hint">{t('cmdAddNoteWhere')}</p>
      </div>
    </>
  )

  const detailOf = (entry: CommandEntryValue): ReactNode => (
    <>
      <div className="tpc-detailHead">
        <div className="tpc-who">
          <div className="tpc-nameLine">
            <h3 className="tpc-name tp-code">{entry.name}</h3>
            {dirty ? <Tag tone="info">{t('cmdUnsaved')}</Tag> : null}
          </div>
          <ClippedText className="tp-hint tpc-path" always text={implPathOf(entry)}>{originLabel(t, entry.origin)} · {shortPathOf(entry)}</ClippedText>
        </div>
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
          <ControlButton disabled={probing} onClick={() => { void runProbe() }}>{t(probing ? 'cmdProbing' : 'cmdProbe')}</ControlButton>
          {entry.origin === 'custom'
            ? <ControlButton disabled={!writable || saving} onClick={() => setRemoveConfirm(true)}>{t('cmdRemove')}</ControlButton>
            : overridden(entry)
              ? <ControlButton disabled={!writable || saving} onClick={() => { void apply(entry.name, 'builtin') }}>{t('cmdReset')}</ControlButton>
              : null}
          <ControlButton
            tone="primary"
            disabled={!writable || saving || !dirty || mode === 'function' || (mode === 'custom' && customPath.trim().length === 0) || (mode === 'system' && !hasSystem(entry)) || (mode === 'builtin' && !hasBuiltin(entry))}
            onClick={() => { if (mode !== 'function') void apply(entry.name, mode, mode === 'custom' ? customPath.trim() : undefined) }}
          >
            {t(saving ? 'cmdSaving' : 'cmdSave')}
          </ControlButton>
        </ConfirmSwap>
      </div>
      <div className="tpc-body">
        {problem(saveError)}
        <div className="tpc-stack">
          <span className="tpc-label">{t('cmdUse')}</span>
          <SegmentedControl id={sourceId} label={t('cmdUse')} value={mode} options={choices} onChange={setMode} disabled={!writable || saving} />
          {entry.origin === 'custom' ? <p className="tp-hint">{t('cmdCustomNoBuiltin')}</p> : null}
        </div>
        <div role="tabpanel" id={`${sourceId}-${mode}-panel`} aria-labelledby={`${sourceId}-${mode}`}>
          {/* 路径字段常驻、靠 grid-template-rows 收放：条件渲染会让下面
              整块内容一帧跳 88px。收起时子树同时 inert，键盘走不进去。 */}
          <Collapse open={mode === 'custom'}>
            <div className="tpc-stack">
              <label className="tpc-label" htmlFor="tpc-customPath">{t('cmdPathLabel')}</label>
              <div className="tpc-pathRow">
                <input
                  id="tpc-customPath"
                  className="tp-field"
                  data-code="true"
                  value={customPath}
                  spellCheck={false}
                  placeholder="D:/tools/zip.exe"
                  onChange={event => setCustomPath(event.target.value)}
                />
                <ControlButton onClick={() => setPickerFor('detail')}>{t('cmdPathBrowse')}</ControlButton>
              </div>
              <span className="tp-hint">{t('cmdPathHint')}</span>
            </div>
          </Collapse>
          {mode === 'system' && !hasSystem(entry) ? <p className="tp-hint">{t('cmdNoSystemTwin')}</p> : null}
          <dl className="tpc-facts">
            <dt>{t('cmdActive')}</dt>
            <dd>{activeLabel(t, entry)}</dd>
            {dirty ? <><dt>{t('cmdImpactAfter')}</dt><dd>{nextLabel}</dd></> : null}
            {entry.origin !== 'sys' || entry.active === 'system'
              ? <><dt>{t('cmdShadow')}</dt><dd>{entry.systemPath ?? t('cmdNoShadow')}</dd></>
              : null}
          </dl>
          <p className="tp-hint">{t('cmdImpactHint')}</p>
        </div>
        <CommandDebugger
          t={t}
          entry={entry}
          activeSummary={activeLabel(t, entry)}
          probe={probeResult}
          probeError={probeError}
          probing={probing}
          onProbe={() => { void runProbe() }}
        />
      </div>
    </>
  )

  return (
    <Modal open headless onClose={requestClose} title={t('cmdPanelTitle')} className="tpc-dialog">
      <div className="tpc-head">
        <h2 className="tpc-title">{t('cmdPanelTitle')}</h2>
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
      </div>
      {envOpen ? <ShellEnvView t={t} /> : null}
      {/* Hidden, not unmounted: the scroll position and the last trial run are still there on return. */}
      <div className="tpc-surface" hidden={envOpen}>
        {rail}
        {list}
        {/* key 挂在命令名上：换一行时整块重挂，不可能再露出上一行的模式和路径。 */}
        <div className="tpc-detail" key={addOpen ? undefined : selectedEntry?.name}>
          {addOpen ? addForm
            : selectedEntry === null ? <div className="tp-hint tpc-empty">{t('cmdPickOne')}</div>
              : detailOf(selectedEntry)}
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
