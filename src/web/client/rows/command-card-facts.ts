/**
 * The rewrite rule behind an `ast_edit` preview: the preview shows the result,
 * and the rule that produced it lives only in the call's `ops` argument.
 * @module @xiaoso/dsh-tool-plus/web/client/rows/command-card-facts
 */

import { argText, type CardTranslate } from '../row-utils.ts'

/** Whether `value` is a plain object — the only op shape the engine sends. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The `ast_edit` card's rule line: the first usable `ops` entry, written the
 * way the tool's own `ops` argument writes it (`pat → out`).
 *
 * Only the first rule is stated, with the count of the entries behind it: the
 * card exists to preview one change, and a call may carry many rules whose
 * patterns are whole AST fragments — listing them would bury the preview. The
 * remaining count is the array tail, not the number of *usable* entries, so it
 * always describes the call as it was made.
 * @param args - the call's parsed arguments, or `null` when its head is gone.
 * @param t - this plugin's card translate seat.
 * @returns the rule line, or `null` when the call carries no usable rule.
 */
export function astEditRuleLine(args: Record<string, unknown> | null, t: CardTranslate): string | null {
  const ops = args?.ops
  if (!Array.isArray(ops)) return null
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index]
    if (!isRecord(op)) continue
    const pat = argText(op, 'pat')
    if (pat === null) continue
    // An empty `out` is a replacement with nothing — the engine's own delete
    // form — so it is a rule the line can state; only a missing or non-string
    // replacement is not a rule at all.
    const replacement = op.out
    if (typeof replacement !== 'string') continue
    // The count covers every *other* entry the call carried, including the ones
    // this loop skipped: a line that says "one rule" must not describe a call
    // that made two.
    const rest = ops.length - 1
    const rule = `${t('astEdit.rules')}: ${pat} →${replacement === '' ? '' : ` ${replacement}`}`
    return rest === 0 ? rule : `${rule} · ${t('astEdit.rulesRest', { count: rest })}`
  }
  return null
}
