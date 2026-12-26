/**
 * 被截断文本的悬停提示（自绘，不用原生 `title`）。
 *
 * 原生 title 有三个毛病：只在真被截断时才该出现却总是出现、要等约一秒、样式和
 * 位置不受控。这里只在 `scrollWidth > clientWidth` 时才出提示，走门户 + fixed
 * 定位，不会被浮层的 `overflow:hidden` 裁掉，亮暗都只用宿主 token。
 *
 * 只用于**只读的、被 ellipsis 截断的**文本（设置说明、命令名、路径）。可交互元素不要套，
 * 会吞掉 hover 语义。
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useStylesheet } from './dom.ts'

const CSS = `
.tpt-tip{position:fixed;z-index:1400;box-sizing:border-box;max-width:min(360px,calc(100vw - 16px));padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;white-space:normal;overflow-wrap:anywhere;pointer-events:none;animation:tpt-in .12s ease both}
.tpt-tip[data-wide="true"]{max-width:min(480px,calc(100vw - 16px));padding:10px 12px}
.tpt-table{border-collapse:collapse;width:100%}
.tpt-table th,.tpt-table td{padding:4px 14px 4px 0;text-align:left;vertical-align:top;font-weight:400}
.tpt-table th:last-child,.tpt-table td:last-child{padding-right:0}
.tpt-table thead th{padding-top:0;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.tpt-table tbody th{white-space:nowrap}
@media (min-width: 520px){.tpt-table td{white-space:nowrap}}
.tpt-sections{display:flex;flex-direction:column;gap:10px}
.tpt-heading{margin-bottom:2px;font-weight:600}
.tpt-body{color:var(--dsw-alias-label-secondary)}
.tpt-pairs{display:grid;grid-template-columns:minmax(140px,auto) minmax(0,1fr);gap:2px 14px;margin:0}
.tpt-pairs>div{display:contents}
.tpt-pairs dd{margin:0;color:var(--dsw-alias-label-secondary)}
.tpt-glyph{flex:none}
.tpt-note{display:block;margin-top:6px;color:var(--dsw-alias-label-secondary)}
@keyframes tpt-in{from{opacity:0}}
@media (prefers-reduced-motion: reduce){.tpt-tip{animation:none}}
`

/** 悬停后多久出提示，跟系统 tooltip 的节奏对齐，但不至于要等一秒。 */
const SHOW_DELAY_MS = 320

/** 一张表格形式的提示：表头、每行（首格是行名）、表下的说明。 */
export interface TipTable {
  readonly head: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly note: string
}

/** 说明里的一段：小标题，下面是正文，或者「情况 — 含义」的对照。 */
export interface TipSection {
  readonly title: string
  readonly text?: string
  readonly rows?: readonly (readonly [name: string, meaning: string])[]
}

/** 提示卡能放的内容：一段文字、一张表格，或分段的说明。 */
export type TipContent = string | TipTable | readonly TipSection[]

/** 提示卡离视口边缘、离目标元素的距离。 */
const VIEWPORT_PAD = 8
const TIP_GAP = 6

/** 按提示卡的实际大小放在目标下方；下方放不下就翻到上方。 */
function placeTip(card: HTMLElement, target: DOMRect): void {
  const below = target.bottom + TIP_GAP
  const fits = below + card.offsetHeight + VIEWPORT_PAD <= window.innerHeight
  card.style.top = `${fits ? below : Math.max(VIEWPORT_PAD, target.top - TIP_GAP - card.offsetHeight)}px`
  card.style.left = `${Math.max(VIEWPORT_PAD, Math.min(target.left, window.innerWidth - card.offsetWidth - VIEWPORT_PAD))}px`
}

/** 该出提示时给出目标元素的位置，不该出就给 null。 */
type TipMeasure = () => DOMRect | null

/** 提示卡的显隐与定位：悬停后延迟执行 measure，滚动或改尺寸立即收起。 */
function useTip(): { target: DOMRect | null; schedule: (measure: TipMeasure) => void; hide: () => void } {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [target, setTarget] = useState<DOMRect | null>(null)
  useStylesheet('tool-plus-tooltip', CSS)

  const clearTimer = (): void => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }
  const hide = (): void => {
    clearTimer()
    setTarget(null)
  }
  const schedule = (measure: TipMeasure): void => {
    clearTimer()
    timer.current = setTimeout(() => setTarget(measure()), SHOW_DELAY_MS)
  }

  // 提示卡是 fixed 的：滚动或改尺寸后原来的坐标就失效了，直接收起。
  useEffect(() => {
    if (target === null) return
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [target])

  useEffect(() => clearTimer, [])
  return { target, schedule, hide }
}

function TableTip({ table }: { table: TipTable }): ReactNode {
  return (
    <>
      <table className="tpt-table">
        <thead><tr>{table.head.map(cell => <th key={cell} scope="col">{cell}</th>)}</tr></thead>
        <tbody>
          {table.rows.map(([name, ...cells]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              {cells.map((cell, index) => <td key={index}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <span className="tpt-note">{table.note}</span>
    </>
  )
}

function SectionsTip({ sections }: { sections: readonly TipSection[] }): ReactNode {
  return (
    <div className="tpt-sections">
      {sections.map(({ title, text, rows }) => (
        <div key={title}>
          <div className="tpt-heading">{title}</div>
          {text === undefined ? null : <div className="tpt-body">{text}</div>}
          {rows === undefined ? null : (
            <dl className="tpt-pairs">
              {rows.map(([name, meaning]) => <div key={name}><dt>{name}</dt><dd>{meaning}</dd></div>)}
            </dl>
          )}
        </div>
      ))}
    </div>
  )
}

function TipCard(props: { target: DOMRect; content: TipContent; id: string }): ReactNode {
  const { target, content, id } = props
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (ref.current !== null) placeTip(ref.current, target)
  }, [target, content])
  return createPortal(
    <div
      ref={ref}
      id={id}
      className="tpt-tip"
      data-wide={typeof content === 'string' ? undefined : 'true'}
      role="tooltip"
    >
      {typeof content === 'string' ? content : 'head' in content ? <TableTip table={content} /> : <SectionsTip sections={content} />}
    </div>,
    document.body,
  )
}

/** 信息图标：表示「停在这里有说明」。 */
export function InfoGlyph(): ReactNode {
  return (
    <svg className="tpt-glyph" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M8 7.1v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="4.6" r="0.9" fill="currentColor" />
    </svg>
  )
}

/**
 * 给一个元素挂上说明：把 `anchor` 展开到元素上，`card` 放在它旁边渲染。
 *
 * @param content - 说明内容。
 * @param shows - 该不该出（例如「没被截断就不出」），不给就总是出。
 */
export function useHint(content: TipContent, shows: (element: HTMLElement) => boolean = () => true): {
  anchor: {
    onPointerEnter: (event: PointerEvent<HTMLElement>) => void
    onPointerLeave: () => void
    onFocus: (event: FocusEvent<HTMLElement>) => void
    onBlur: () => void
    'aria-describedby': string | undefined
  }
  card: ReactNode
} {
  const id = useId()
  const { target, schedule, hide } = useTip()
  const show = (event: { currentTarget: HTMLElement }): void => {
    const element = event.currentTarget
    schedule(() => element.isConnected && shows(element) ? element.getBoundingClientRect() : null)
  }
  return {
    anchor: {
      onPointerEnter: show,
      onPointerLeave: hide,
      onFocus: show,
      onBlur: hide,
      'aria-describedby': target === null ? undefined : id,
    },
    card: target === null ? null : <TipCard id={id} target={target} content={content} />,
  }
}

/**
 * 设置页选项后的信息图标：悬停或键盘聚焦时显示完整说明。
 * 真实 button，Tab 可达；图标本身 aria-hidden，可读文本由 aria-label 提供。
 */
export function InfoTip(props: { content: TipContent; label: string }): ReactNode {
  const { anchor, card } = useHint(props.content)
  return (
    <>
      <button type="button" className="tp-infoBtn" aria-label={props.label} {...anchor}><InfoGlyph /></button>
      {card}
    </>
  )
}

/**
 * 一段可能被 ellipsis 截断的文本：真截断了才在悬停/聚焦时出提示。
 *
 * @param props.text - 完整文本（提示里显示这一份）。
 * @param props.id - 让别的元素用 aria-describedby 指到这段文本。
 * @param props.className - 作用在文本元素上的类（该元素负责 ellipsis）。
 * @param props.children - 元素里要显示的（可能是缩短版）；不给就用 `text`。
 * @param props.always - 元素里显示的是 `text` 的缩写（长度上不会溢出 CSS），
 *   所以「有没有被截断」量不出来：给真就一直出提示。路径行就是这种。
 */
export function ClippedText(props: { text: string; id?: string; className?: string; always?: boolean; children?: ReactNode }): ReactNode {
  const { text, id, className, always = false, children } = props
  const { anchor, card } = useHint(text, element => always || element.scrollWidth > element.clientWidth + 1)
  return (
    <>
      <span id={id} className={className} {...anchor}>{children ?? text}</span>
      {card}
    </>
  )
}
