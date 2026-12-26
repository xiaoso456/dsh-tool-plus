/**
 * `ast_edit` row: the engine's own change preview.
 *
 * The AST engine already renders a grouped preview (file header, replacement
 * count, the first line of each change) and the Host reads its changes back as
 * hunks, which this card draws as a diff. Only first lines are known, so no `±`
 * totals are shown. A preview without hunks (an older session) is shown as text.
 * The call only stages the change; sessions from before that recorded `applied`.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/AstEditRow
 */

import { useMemo } from 'react'
import { CodeBlock, DiffBlock } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { narrowAstEditCardMeta } from '../../contract.ts'
import { CARD_LOCALE_NS } from '../labels.ts'
import { displayPath } from '../card-paths.ts'
import {
  cardMeta, cardState, cardTitle, diffBlockLabels, isErrorResult, parseCardArgs, resultText,
} from '../row-utils.ts'
import { Facts } from '../Facts.tsx'
import { CardBoundary, GenericCard, ToolCardShell } from '../ToolCardShell.tsx'
import { astEditRuleLine } from './command-card-facts.ts'

/** Props the slot hands this row, plus its own locale seat. */
type RowProps = ToolCallViewProps & PropsLocale<typeof CARD_LOCALE_NS>

/** The engine reports parse failures in its result text, not in the metadata. */
const PARSE_ERROR = /parse error/i

/**
 * Render an `ast_edit` call as a change preview.
 * @param props - the slot's owner props and this plugin's translate seat.
 * @returns the preview card, or the generic shell when there is no preview.
 */
export default function AstEditRow(props: RowProps) {
  const title = cardTitle(props.toolName, props.t, 'title.astEdit')
  return (
    <CardBoundary {...props} title={title}>
      <AstEditCard {...props} title={title} />
    </CardBoundary>
  )
}

/**
 * The card itself, inside the boundary.
 * @param props - row props plus the resolved title.
 * @returns the preview card.
 */
function AstEditCard(props: RowProps & { title: string }) {
  const { t, block, cwd, home } = props
  const args = parseCardArgs(block)
  const meta = useMemo(() => narrowAstEditCardMeta(cardMeta(block)), [block])
  const diffs = useMemo(() => meta?.diffs?.map(hunk => ({ ...hunk, path: displayPath(hunk.path, cwd, home) })), [meta, cwd, home])
  if (isErrorResult(block) || meta === null || (diffs === undefined && meta.preview === '')) {
    return <GenericCard {...props} args={args} />
  }
  const files = meta.files.length
  const single = files === 1 ? meta.files[0]?.path : undefined
  const output = resultText(block)
  const parseErrors = PARSE_ERROR.test(output)
  // A staged result repeats the whole preview for the model: only its parse issues are news here.
  const issuesAt = output.indexOf('\nParse issues')
  const note = meta.applied ? output : issuesAt < 0 ? '' : output.slice(issuesAt).trim()
  // The body previews the *result*; the rule that produced it is only in the
  // call's own arguments, so it is stated above the preview.
  const rule = astEditRuleLine(args, t)
  // The file count is only news when the head names no file.
  const facts = [...meta.applied ? [] : [t('astEdit.staged')], t('astEdit.replacements', { count: meta.replacements })]
  return (
    <ToolCardShell
      {...props}
      args={args}
      state={cardState(block)}
      summary={single === undefined ? t('astEdit.files', { count: files }) : displayPath(single, cwd, home)}
      summaryKind={single === undefined ? 'text' : 'path'}
      suffix={<Facts items={facts} />}
      filePath={single}
    >
      <div className="twc-body">
        {rule !== null && <p className="twc-note">{rule}</p>}
        {diffs === undefined
          ? <CodeBlock code={meta.preview} copyLabel={t('copy')} copiedLabel={t('copied')} />
          : <DiffBlock diffs={diffs} labels={diffBlockLabels(t)} />}
        {!meta.applied && <p className="twc-note">{t('astEdit.stagedNote')}</p>}
        {note !== '' && (
          <p className="twc-note">{parseErrors ? `${t('astEdit.parseErrors')}: ${note}` : note}</p>
        )}
      </div>
    </ToolCardShell>
  )
}
