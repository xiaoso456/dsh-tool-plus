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

import { useEffect, useId, useInsertionEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const CSS = `
.tpt-tip{position:fixed;z-index:1400;box-sizing:border-box;max-width:min(360px,calc(100vw - 16px));padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;white-space:normal;overflow-wrap:anywhere;pointer-events:none;animation:tpt-in .12s ease both}
.tpt-tip[data-wide="true"]{max-width:min(480px,calc(100vw - 16px));padding:10px 12px}
.tpt-table{border-collapse:collapse;width:100%}
.tpt-table th,.tpt-table td{padding:4px 14px 4px 0;text-align:left;vertical-align:top;font-weight:400}
.tpt-table th:last-child,.tpt-table td:last-child{padding-right:0}
.tpt-table thead th{padding-top:0;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.tpt-table tbody th{white-space:nowrap}
@media (min-width: 520px){.tpt-table td{white-space:nowrap}}
.tpt-note{display:block;margin-top:6px;color:var(--dsw-alias-label-secondary)}
@keyframes tpt-in{from{opacity:0}}
@media (prefers-reduced-motion: reduce){.tpt-tip{animation:none}}
`

let cssInjected = false
function injectCss(): void {
  if (cssInjected || typeof document === 'undefined') return
  cssInjected = true
  const id = 'tool-plus-tooltip'
  if (document.querySelector('style[data-plugin-css="' + id + '"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = '@xiaoso/dsh-tool-plus'
  tag.dataset.pluginCss = id
  tag.textContent = CSS
  document.head.appendChild(tag)
}

/** 悬停后多久出提示，跟系统 tooltip 的节奏对齐，但不至于要等一秒。 */
const SHOW_DELAY_MS = 320

/** 一张表格形式的提示：表头、每行（首格是行名）、表下的说明。 */
export interface TipTable {
  readonly head: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly note: string
}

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
  useInsertionEffect(injectCss, [])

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

function TipCard(props: { target: DOMRect; content: string | TipTable; id?: string }): ReactNode {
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
      {typeof content === 'string' ? content : (
        <>
          <table className="tpt-table">
            <thead><tr>{content.head.map(cell => <th key={cell} scope="col">{cell}</th>)}</tr></thead>
            <tbody>
              {content.rows.map(([name, ...cells]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  {cells.map((cell, index) => <td key={index}>{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <span className="tpt-note">{content.note}</span>
        </>
      )}
    </div>,
    document.body,
  )
}

/**
 * 设置页选项后的信息图标：悬停或键盘聚焦时显示完整说明。
 * 真实 button，Tab 可达；图标本身 aria-hidden，可读文本由 aria-label 提供。
 */
export function InfoTip(props: { content: string | TipTable; label: string }): ReactNode {
  const { content, label } = props
  const tipId = useId()
  const ref = useRef<HTMLButtonElement | null>(null)
  const { target, schedule, hide } = useTip()
  const show = (): void => {
    schedule(() => ref.current?.getBoundingClientRect() ?? null)
  }
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="tp-infoBtn"
        aria-label={label}
        aria-describedby={target === null ? undefined : tipId}
        onPointerEnter={show}
        onPointerLeave={hide}
        onFocus={show}
        onBlur={hide}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M8 7.1v4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="8" cy="4.6" r="0.9" fill="currentColor" />
        </svg>
      </button>
      {target === null ? null : <TipCard id={tipId} target={target} content={content} />}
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
  const ref = useRef<HTMLSpanElement | null>(null)
  const { target, schedule: scheduleTip, hide } = useTip()
  const schedule = (): void => {
    scheduleTip(() => {
      const element = ref.current
      if (element === null) return null
      if (!always && element.scrollWidth <= element.clientWidth + 1) return null
      return element.getBoundingClientRect()
    })
  }

  return (
    <>
      <span
        ref={ref}
        id={id}
        className={className}
        onPointerEnter={schedule}
        onPointerLeave={hide}
        onFocus={schedule}
        onBlur={hide}
      >
        {children ?? text}
      </span>
      {target === null ? null : <TipCard target={target} content={text} />}
    </>
  )
}
