/**
 * The shared card shell every row renders through.
 *
 * The shipped `ToolRow` is not reusable from a plugin (ui-tool is not part of
 * the client platform baseline), so this is our own: one header line and a body
 * that is either the card a row built or the flattened result text. The header
 * states, in order, what the call is for (its `description`), what it acts on
 * (a link when that is a file), how it failed, what came of it, and a badge when
 * it did not end well. Everything the host publishes as a primitive — the
 * disclosure, the status tag, the inspect pill — is used as is, so the rows read
 * like the shipped ones beside them. Only a running row looks different: its
 * glyph turns and it counts the seconds (`Running.tsx`).
 *
 * Two properties matter more than the visuals:
 * - **Never throw.** Every value is coerced defensively, and {@link CardBoundary}
 *   turns a crash inside a card into the same generic shell, because an
 *   exception reaching the slot retires the cell and abdicates the call to the
 *   shipped row.
 * - **Theme tokens only.** `card-styles.ts` reads `--dsw-alias-*` and hard-codes
 *   no colour, so light and dark both come out right.
 * @module @xiaoso/dsh-tool-plus/web/client/ToolCardShell
 */

import { Component, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import {
  DisclosureRow, IconApiOutlineRegular, IconBrowseOutlineRegular, IconEditOutlineRegular,
  IconSearchOutlineRegular, IconSparkleRegular, InspectButton, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { narrowReadFileCardMeta } from '../contract.ts'
import { injectCardStyles } from './card-styles.ts'
import { openablePath } from './card-paths.ts'
import { Elapsed, RunningRing } from './Running.tsx'
import {
  callIntent, cardArgsRaw, cardMeta, cardState, firstLine, resultText, runningSince, stateStatus, type CardBlockView,
  type CardState, type CardTranslate,
} from './row-utils.ts'
import { leadingGlyph, type CardLeadingGlyph } from './rows/card-leading.ts'
import { fallbackCardLink, fallbackCardSummary, fallbackSummaryKind, type SummaryKind } from './rows/fallback-card-facts.ts'

/** Leading glyphs (the shipped table): every glyph renders at 14 inside the 16px leading box. */
const LEADING_GLYPHS: Record<CardLeadingGlyph, ReactNode> = {
  bash: <IconApiOutlineRegular size={14} />,
  read: <IconBrowseOutlineRegular size={14} />,
  edit: <IconEditOutlineRegular size={14} />,
  search: <IconSearchOutlineRegular size={14} />,
  others: <IconSparkleRegular size={14} />,
}

/** What a row hands on to every card it may render: the slot's owner props plus the resolved title. */
export interface CardSeat extends Partial<Pick<ToolCallViewProps, 'cwd' | 'home' | 'openFile' | 'inspect'>> {
  /** Subscribes to the enclosing turn, so folding a turn also closes its cards. */
  useDisclosure: ToolCallViewProps['useDisclosure']
  /** Card translate seat. */
  t: CardTranslate
  /** Localized title (the tool name). */
  title: string
  /** Wire tool name selecting the leading glyph; absent/unknown = the generic glyph. */
  toolName?: string | null | undefined
}

/** A trailing status capsule: how a call ended, when that is not "fine". */
export interface CardBadge {
  label: string
  tone: 'error' | 'warning'
}

/** Props of {@link ToolCardShell}. */
export interface ToolCardShellProps extends CardSeat {
  /** Run state driving the ring and the status word. */
  state: CardState
  /** Unix time in ms a running call began at; the head then counts its seconds. */
  runningSince?: number | undefined
  /** The call's parsed arguments; the head opens with the intent they state. */
  args?: Record<string, unknown> | null | undefined
  /** What the call acts on; empty renders no separator. */
  summary?: string | null | undefined
  summaryKind?: SummaryKind | undefined
  /** Trailing facts, clipped apart from the summary. */
  suffix?: ReactNode
  /** The file the summary opens; ignored when the host's viewer could not resolve it. */
  filePath?: string | null | undefined
  /** 1-based line the call was about; absent opens the file at its start. */
  filePathLine?: number | null | undefined
  /** The failure's own words, after the summary. */
  failure?: string | undefined
  badge?: CardBadge | null | undefined
  /** Small picture of the result, shown while the card is closed. */
  thumbnail?: ReactNode
  /** Buttons behind the head, told whether someone is at the card. */
  controls?: ((attended: boolean) => ReactNode) | undefined
  /** Body text used when no `children` card is supplied. */
  text?: string | null | undefined
  /** Card body; wins over `text` when supplied. */
  children?: ReactNode
}

/** Whether a React node would draw anything. */
function hasContent(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== ''
}

/** The dot between two facts of the head. */
function Separator() {
  return <span className="twc-sep" aria-hidden />
}

/** The row owns Enter/Space; without this the key would toggle it before the focused link fires. */
function keepActivationKeys(event: KeyboardEvent<HTMLElement>): void {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
}

/** Whether the pointer or the keyboard is on the card; always so on a screen without hovering. */
function useAttention() {
  const [pointed, setPointed] = useState(false)
  const [focused, setFocused] = useState(false)
  const [canHover] = useState(() => typeof window === 'undefined' || window.matchMedia('(hover: hover)').matches)
  return {
    attended: pointed || focused || !canHover,
    watch: {
      onPointerEnter: () => { setPointed(true) },
      onPointerLeave: () => { setPointed(false) },
      // A click leaves the focus behind; only the keyboard's counts as still being there.
      onFocus: (event: FocusEvent<HTMLElement>) => { setFocused(event.target.matches(':focus-visible')) },
      onBlur: (event: FocusEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) },
    },
  }
}

/** The summary's text. A path is split so that a narrow row clips its directories, not its name. */
function Subject({ text, kind }: { text: string; kind: SummaryKind }) {
  if (kind === 'code') return <span className="twc-clip twc-code">{text}</span>
  const cut = kind === 'path' ? text.lastIndexOf('/') + 1 : 0
  if (cut === 0) return <span className="twc-clip">{text}</span>
  return (
    <>
      <span className="twc-clip twc-directory">{text.slice(0, cut)}</span>
      <span className="twc-clip">{text.slice(cut)}</span>
    </>
  )
}

/**
 * Render the shared card shell.
 * @param props - see {@link ToolCardShellProps}.
 * @returns the card row and, when expanded, its body.
 */
export function ToolCardShell(props: ToolCardShellProps) {
  injectCardStyles()
  const { t, state, title, children, filePath, openFile, inspect, badge, useDisclosure } = props
  const { expanded, toggle } = useDisclosure()
  const { attended, watch } = useAttention()
  const bodyCard = hasContent(children) ? children : null
  const bodyText = typeof props.text === 'string' && props.text !== '' ? props.text : null
  const expandable = bodyCard !== null || bodyText !== null
  const open = expanded && expandable
  const status = stateStatus(state, t)
  const intent = callIntent(props.args ?? null)
  const summary = typeof props.summary === 'string' ? props.summary : ''
  const failure = props.failure ?? ''
  const target = typeof filePath === 'string' ? openablePath(filePath, props.cwd) : null
  const link = target !== null && openFile !== undefined
    ? (event: MouseEvent<HTMLButtonElement>): void => {
      event.stopPropagation()
      const line = props.filePathLine
      if (typeof line === 'number') openFile(target, { line })
      else openFile(target)
    }
    : null
  const subject = <Subject text={summary} kind={props.summaryKind ?? 'text'} />

  const head = (
    <>
      {intent !== '' && <><Separator /><span className="twc-clip twc-intent">{intent}</span></>}
      {summary !== '' && (
        <>
          <Separator />
          {link === null
            ? <span className="twc-subject">{subject}</span>
            : (
              <button type="button" className="twc-subject twc-link" title={summary} onClick={link} onKeyDown={keepActivationKeys}>
                {subject}
              </button>
            )}
        </>
      )}
      {failure !== '' && <><Separator /><span className="twc-clip twc-failure">{failure}</span></>}
      {hasContent(props.suffix) && <span className="twc-suffix">{props.suffix}</span>}
      {props.runningSince !== undefined && <Elapsed since={props.runningSince} t={t} />}
      {!open && props.thumbnail}
      {badge !== undefined && badge !== null && (
        <Tag tone="neutral" className="twc-badge"><span className="twc-badgeDot" data-tone={badge.tone} aria-hidden />{badge.label}</Tag>
      )}
    </>
  )
  // Right behind the head, and not part of it: the head is one button, and these are others.
  const inspectable = open && inspect !== undefined
  const accessory = props.controls === undefined && !inspectable
    ? undefined
    : (
      <>
        {props.controls?.(attended)}
        {inspectable && <InspectButton label={t('inspect')} onClick={inspect} className="twc-inspect" />}
      </>
    )
  /** With something behind it the head ends at its text; the rest of the line still opens the card. */
  const toggleFromLine = (event: MouseEvent<HTMLElement>): void => {
    if (expandable && event.target instanceof Element && event.target.matches('[data-disclosure-header]')) toggle()
  }

  return (
    <div className="twc-root" data-inspect-scope data-state={state} data-failed={failure !== '' || undefined} data-tool={title} onClick={toggleFromLine} {...props.controls === undefined ? {} : watch}>
      {status !== null && <span className="twc-visuallyHidden">{status}</span>}
      <DisclosureRow
        rowClassName="twc-row"
        leadingClassName="twc-leading"
        titleClassName="twc-title"
        icon={state === 'running' ? <RunningRing /> : LEADING_GLYPHS[leadingGlyph(props.toolName)]}
        title={title}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={head}
        headerAccessory={accessory}
      >
        <div className="twc-bodyWrap">
          {bodyCard ?? <pre className="twc-text">{bodyText}</pre>}
        </div>
      </DisclosureRow>
    </div>
  )
}

/** Props of {@link GenericCard}. */
export interface GenericCardProps extends CardSeat {
  /** The frozen call node. */
  block: CardBlockView
  /** The call's parsed arguments, when there are any. */
  args: Record<string, unknown> | null
}

/**
 * The generic card: every row's degradation path.
 *
 * A card is only drawn once its metadata passed a `narrow*` guard, so anything
 * else — a running call, a window-truncated call, a failure, a payload from
 * another plugin version — lands here with the call's own title, run state, the
 * fact its arguments state, and result text.
 * @param props - see {@link GenericCardProps}.
 * @returns the generic shell.
 */
export function GenericCard(props: GenericCardProps) {
  const { t, block, args, toolName, cwd, home } = props
  const state = cardState(block)
  const output = resultText(block)
  const file = narrowReadFileCardMeta(cardMeta(block))
  // A failed read has usually named a file that is not there; a failed edit has not.
  const unopenable = file?.directory === true || (state === 'error' && toolName === 'read')
  const link = unopenable ? null : file?.path ?? fallbackCardLink(toolName, args)
  return (
    <ToolCardShell
      {...props}
      state={state}
      runningSince={runningSince(block)}
      summary={fallbackCardSummary(toolName, args, cwd, t, cardArgsRaw(block), home)}
      summaryKind={fallbackSummaryKind(toolName)}
      filePath={link}
      failure={state === 'error' ? firstLine(output) : undefined}
      badge={state === 'warning' ? { label: t('stopped'), tone: 'warning' } : null}
      text={output}
    />
  )
}

/** Props of {@link CardBoundary}. */
export interface CardBoundaryProps extends CardSeat {
  /** The call node, so the fallback can still offer its result text. */
  block?: CardBlockView | undefined
  /** The card to protect. */
  children: ReactNode
}

/** State of {@link CardBoundary}: the caught failure, once there is one. */
interface CardBoundaryState { failure: string | null }

/** Best-effort message for a thrown value; never throws itself. */
function failureText(error: unknown): string {
  try {
    if (error instanceof Error && typeof error.message === 'string' && error.message !== '') return error.message
    if (typeof error === 'string' && error !== '') return error
  } catch {
    // A hostile `message` getter is not worth a second failure.
  }
  return 'Unknown card error'
}

/**
 * Contain a card's render failure: the fallback is a generic shell (never the
 * card's own chrome), so one malformed payload cannot take the call's cell —
 * or the whole slot — down with it.
 */
export class CardBoundary extends Component<CardBoundaryProps, CardBoundaryState> {
  override state: CardBoundaryState = { failure: null }

  /** React's error-boundary hook: record the failure and render the fallback. */
  static getDerivedStateFromError(error: unknown): CardBoundaryState {
    return { failure: failureText(error) }
  }

  /** Report the failure without rethrowing. */
  override componentDidCatch(error: unknown): void {
    console.error('[tool-plus] a web tool card failed to render; showing the generic card instead.', error)
  }

  override render(): ReactNode {
    const { failure } = this.state
    const { children, block, ...seat } = this.props
    if (failure === null) return children
    let text: string | null = null
    try {
      text = block === undefined ? null : resultText(block)
    } catch {
      text = null
    }
    return <ToolCardShell {...seat} state="error" failure={firstLine(failure)} text={text} />
  }
}
