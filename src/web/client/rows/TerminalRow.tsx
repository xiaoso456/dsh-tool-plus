/**
 * `bash` row: a terminal card for foreground runs, a generic row for jobs.
 *
 * The card's command comes from the arguments, its working directory from the
 * arguments falling back to the Host projection and then the session root, and
 * its exit status from the Host projection — the trailing `[exit code: N]`
 * marker is only parsed to keep it out of the output pane (and to recover the
 * signal name the projection does not carry). A call the Host handed to a
 * background job shows the job id instead: its result is a hand-off notice,
 * not a finished command. While either still runs, the row ends in the buttons
 * that move it to the background or stop it.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/TerminalRow
 */

import { TerminalBlock } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { narrowTerminalCardMeta } from '../../contract.ts'
import { CARD_LOCALE_NS } from '../labels.ts'
import {
  argText, cardMeta, cardState, cardTitle, firstLine, isErrorResult, parseCardArgs, parseShellStatus, resultText,
  runningSince, terminalBlockLabels,
} from '../row-utils.ts'
import { CallControls } from '../CallControls.tsx'
import { Facts } from '../Facts.tsx'
import { CardBoundary, GenericCard, ToolCardShell, type CardBadge } from '../ToolCardShell.tsx'

/**
 * Props the slot hands this row, plus its own locale seat. Every session-scoped
 * slot also gets the session's id; the package that declares it is not one we depend on.
 */
type RowProps = ToolCallViewProps & PropsLocale<typeof CARD_LOCALE_NS> & { sessionId: string }

/**
 * Render a `bash` call as a terminal card.
 * @param props - the slot's owner props and this plugin's translate seat.
 * @returns the terminal card, the job hand-off row, or the generic shell.
 */
export default function TerminalRow(props: RowProps) {
  const title = cardTitle(props.toolName, props.t, 'title.bash')
  return (
    <CardBoundary {...props} title={title}>
      <TerminalCard {...props} title={title} />
    </CardBoundary>
  )
}

/** The card itself, inside the boundary. */
function TerminalCard(props: RowProps & { title: string }) {
  const { t, block, cwd: sessionCwd, home } = props
  const args = parseCardArgs(block)
  const meta = narrowTerminalCardMeta(cardMeta(block))
  const command = argText(args, 'command')
  const state = cardState(block)
  if (isErrorResult(block) || command === null) return <GenericCard {...props} args={args} />
  // The rest of a multi-line command belongs to the body, which draws all of it.
  const head = { ...props, args, state, runningSince: runningSince(block), summary: firstLine(command), summaryKind: 'code' as const }
  const controls = (jobId?: string) => (attended: boolean) => (
    <CallControls sessionId={props.sessionId} callId={props.callId} jobId={jobId} attended={attended} t={t} />
  )
  if (meta !== null && meta.mode === 'background') {
    return <ToolCardShell {...head} controls={controls(meta.jobId)} suffix={<Facts items={[t('bash.background', { jobId: meta.jobId })]} />} text={resultText(block)} />
  }
  const foreground = meta !== null && meta.mode === 'foreground' ? meta : null
  const status = parseShellStatus(resultText(block))
  const running = state === 'running'
  const interruption = status.timedOut || foreground?.timedOut === true
    ? t('timedOut')
    : foreground?.stoppedByUser === true ? t('stopped') : foreground?.aborted === true ? t('cancelled') : null
  // An interrupted run has no exit status to report: the deadline or the
  // cancellation is the outcome, and the row must not paint it as a clean exit.
  const exitCode = running || interruption !== null ? undefined : foreground?.exitCode ?? status.exitCode ?? undefined
  return (
    <ToolCardShell {...head} controls={running ? controls() : undefined} badge={outcomeBadge(interruption, exitCode, status.signal, t)}>
      <TerminalBlock
        command={command}
        cwd={argText(args, 'cwd') ?? foreground?.workingDir ?? sessionCwd}
        home={home}
        output={status.output}
        exitCode={exitCode}
        signal={status.signal}
        running={running}
        labels={terminalBlockLabels(t)}
        className="twc-body"
      />
    </ToolCardShell>
  )
}

/** How the command ended, when a closed row would otherwise look like a success. */
function outcomeBadge(interruption: string | null, exitCode: number | undefined, signal: string | undefined, t: RowProps['t']): CardBadge | null {
  if (interruption !== null) return { label: interruption, tone: 'warning' }
  if (signal !== undefined) return { label: t('terminal.signal', { signal }), tone: 'error' }
  if (exitCode === undefined || exitCode === 0) return null
  return { label: t('terminal.exitCode', { code: exitCode }), tone: 'error' }
}
