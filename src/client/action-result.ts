/**
 * What a button of the settings page (`kind: 'action'`) shows once its endpoint
 * has answered, by endpoint. No React or DOM, so it can be tested on its own;
 * `ActionReport` draws it.
 * @module @xiaoso/dsh-tool-plus/client/action-result
 */
import { BROWSER_DETECT_ENDPOINT, FILE_OPEN_SPEED_ENDPOINT, type BrowserDetectValue, type FileOpenSpeedValue } from '../rpc/runtime-status.ts'
import { fill, type BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

/** One measured value, drawn as a bar with its number. */
export interface ActionFigure {
  label: string
  value: string
  /** Length of the bar, 0 to 1. */
  share: number
  /** This is the value that is out of line. */
  wrong: boolean
}

/** Something the user can do, and what it costs. */
export interface ActionAdvice {
  icon: 'folder' | 'shield' | 'switch'
  text: string
  cost: string
}

export interface ActionResult {
  /** `warn`: it worked, and found something to act on; `error`: it did not work. */
  tone: 'ok' | 'warn' | 'error'
  /** The outcome in one line. */
  text: string
  detail?: string
  figures?: readonly ActionFigure[]
  advice?: { title: string; items: readonly ActionAdvice[] }
}

function browsersResult(t: Translate, { found }: BrowserDetectValue): ActionResult {
  return found.length === 0
    ? { tone: 'warn', text: t('browserProbeNone') }
    : {
        tone: 'ok',
        text: fill(t('browserProbeFound'), { count: found.length }),
        detail: found.map(browser => `${browser.name}: ${browser.path}`).join('\n'),
      }
}

const OPEN_SPEED_TEXT: Record<FileOpenSpeedValue['slow'], { text: BashPlusLocaleKey; detail: BashPlusLocaleKey }> = {
  none: { text: 'fileOpenFine', detail: 'fileOpenFineDetail' },
  'first-open': { text: 'fileOpenFirstSlow', detail: 'fileOpenFirstSlowDetail' },
  'every-open': { text: 'fileOpenAlwaysSlow', detail: 'fileOpenAlwaysSlowDetail' },
}

const OPEN_SPEED_ADVICE: Record<Exclude<FileOpenSpeedValue['slow'], 'none'>, readonly { icon: ActionAdvice['icon']; text: BashPlusLocaleKey; cost: BashPlusLocaleKey }[]> = {
  'first-open': [
    { icon: 'folder', text: 'fileOpenExclude', cost: 'fileOpenExcludeCost' },
    { icon: 'shield', text: 'fileOpenTurnOff', cost: 'fileOpenTurnOffCost' },
  ],
  'every-open': [
    { icon: 'folder', text: 'fileOpenTrust', cost: 'fileOpenTrustCost' },
    { icon: 'switch', text: 'fileOpenSwitch', cost: 'fileOpenSwitchCost' },
  ],
}

function openSpeedResult(t: Translate, { slow, firstMs, againMs, normalMs }: FileOpenSpeedValue): ActionResult {
  // The scale never gets shorter than ten times normal, or normal times would fill it and look slow.
  const longest = Math.max(firstMs, againMs, normalMs * 10)
  const figure = (label: BashPlusLocaleKey, ms: number, wrong = false): ActionFigure =>
    ({ label: t(label), value: fill(t('fileOpenMs'), { ms: ms.toFixed(2) }), share: ms / longest, wrong })
  // Two digits: the next run comes out a little different anyway.
  const times = Number(((slow === 'every-open' ? againMs : firstMs) / normalMs).toPrecision(2))
  return {
    tone: slow === 'none' ? 'ok' : 'warn',
    text: fill(t(OPEN_SPEED_TEXT[slow].text), { times }),
    detail: t(OPEN_SPEED_TEXT[slow].detail),
    figures: [
      figure('fileOpenFirst', firstMs, slow !== 'none'),
      figure('fileOpenAgain', againMs, slow === 'every-open'),
      figure('fileOpenNormal', normalMs),
    ],
    ...slow === 'none' ? {} : {
      advice: {
        title: t('fileOpenAdvice'),
        items: OPEN_SPEED_ADVICE[slow].map(({ icon, text, cost }) => ({ icon, text: t(text), cost: t(cost) })),
      },
    },
  }
}

const RESULTS: Readonly<Record<string, (t: Translate, value: never) => ActionResult>> = {
  [BROWSER_DETECT_ENDPOINT]: browsersResult,
  [FILE_OPEN_SPEED_ENDPOINT]: openSpeedResult,
}

export function actionResult(t: Translate, endpoint: string, value: unknown): ActionResult {
  return RESULTS[endpoint]!(t, value as never)
}
