/**
 * `write` row: a content preview card.
 *
 * The engine's write card is a preview of what was written, not a diff, and
 * the content is in the arguments — so the card is complete while the call is
 * still running, and the line count is counted on the client exactly as the
 * engine's own header does. The language hint comes from the Host projection
 * (`meta.lang`), which is the only part the arguments cannot supply.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/WriteRow
 */

import { CodeBlock } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { narrowWriteCardMeta } from '../../contract.ts'
import { CARD_LOCALE_NS } from '../labels.ts'
import { displayPath } from '../card-paths.ts'
import {
  argText, cardMeta, cardState, cardTitle, isErrorResult, lineCount, parseCardArgs, resultText,
} from '../row-utils.ts'
import { Facts } from '../Facts.tsx'
import { CardBoundary, GenericCard, ToolCardShell } from '../ToolCardShell.tsx'

/** Props the slot hands this row, plus its own locale seat. */
type RowProps = ToolCallViewProps & PropsLocale<typeof CARD_LOCALE_NS>

/**
 * Render a `write` call as a content preview.
 * @param props - the slot's owner props and this plugin's translate seat.
 * @returns the card, or the generic shell when the arguments are unusable.
 */
export default function WriteRow(props: RowProps) {
  const title = cardTitle(props.toolName, props.t, 'title.write')
  return (
    <CardBoundary {...props} title={title}>
      <WriteCard {...props} title={title} />
    </CardBoundary>
  )
}

/**
 * The card itself, inside the boundary.
 * @param props - row props plus the resolved title.
 * @returns the preview card.
 */
function WriteCard(props: RowProps & { title: string }) {
  const { t, block, cwd, home } = props
  const args = parseCardArgs(block)
  const meta = narrowWriteCardMeta(cardMeta(block))
  const content = typeof args?.content === 'string' ? args.content : null
  const path = meta?.path ?? argText(args, 'path') ?? argText(args, 'file_path')
  if (isErrorResult(block) || content === null || path === null) {
    return <GenericCard {...props} args={args} />
  }
  const facts = [t('write.lines', { count: lineCount(content) }), ...meta?.madeExecutable === true ? [t('write.madeExecutable')] : []]
  const output = resultText(block)
  return (
    <ToolCardShell
      {...props}
      args={args}
      state={cardState(block)}
      summary={displayPath(path, cwd, home)}
      summaryKind="path"
      suffix={<Facts items={facts} />}
      filePath={path}
    >
      <div className="twc-body">
        <CodeBlock
          code={content}
          lang={meta?.lang}
          lineNumbers
          copyLabel={t('copy')}
          copiedLabel={t('copied')}
        />
        {output !== '' && <p className="twc-note">{output}</p>}
      </div>
    </ToolCardShell>
  )
}
