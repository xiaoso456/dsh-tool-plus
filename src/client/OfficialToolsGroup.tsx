/**
 * 「官方工具」: one switch for each of DSH's own tools in our presets. The list
 * comes from the host; the ones we know get a name and advice of ours, the
 * others show what they say about themselves. The list is long and rarely
 * touched, so it starts folded and the heading says what is off.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useId, type ReactNode } from 'react'
import { KNOWN_OFFICIAL_TOOLS } from '../config/official-tools.ts'
import type { OfficialToolsValue } from '../rpc/official-tools.ts'
import { Switch } from './controls.tsx'
import { SettingsGroup } from './group.tsx'
import type { BashPlusLocaleKey } from './locales.ts'
import { RowBadges, RowText, type ToolsControl } from './rows.tsx'
import { InfoTip } from './tooltip.tsx'

type Translate = (key: BashPlusLocaleKey) => string

const knownFor = (id: string) => KNOWN_OFFICIAL_TOOLS.find(known => known.id === id)

/** How many the heading names before it only counts. */
const NAMED_IN_HEADING = 2

/** What is off, for the heading of the folded card. */
function offText(t: Translate, names: readonly string[]): string {
  if (names.length === 0) return t('officialToolsAllOn')
  return t(names.length > NAMED_IN_HEADING ? 'officialToolsOffMore' : 'officialToolsOff')
    .replace('{names}', () => names.slice(0, NAMED_IN_HEADING).join(t('listSeparator')))
    .replace('{count}', String(names.length))
}

function titleOf(t: Translate, id: string): string {
  const known = knownFor(id)
  return known === undefined ? id : t(known.labelKey)
}

function ToolSwitch(props: {
  t: Translate
  item: OfficialToolsValue
  on: boolean
  onByDefault: boolean
  disabled: boolean
  onChange: (on: boolean) => void
}): ReactNode {
  const { t, item, on, onByDefault, disabled, onChange } = props
  const titleId = useId()
  const hintId = useId()
  const known = knownFor(item.id)
  const title = titleOf(t, item.id)
  return (
    <div className="tp-row" data-testid={`official-tool-${item.id}`}>
      <RowText hint={known === undefined ? item.description : t(known.hintKey)} hintId={hintId}>
        <span className="tp-rowTitle" id={titleId}>{title}</span>
        {known === undefined ? null : <InfoTip content={item.tools.join(', ')} label={title + ' ' + t('tipLabel')} />}
        <RowBadges t={t} overridden={on !== onByDefault} disabled={disabled} onReset={() => onChange(onByDefault)} />
      </RowText>
      <Switch aria-labelledby={titleId} aria-describedby={hintId} disabled={disabled} checked={on} onChange={onChange} />
    </div>
  )
}

export function OfficialToolsGroup(props: {
  t: Translate
  /** Undefined until the host has answered. */
  list: readonly OfficialToolsValue[] | undefined
  control: ToolsControl
  disabled: boolean
  onEdit: (field: string, value: readonly string[]) => void
}): ReactNode {
  const { t, list, control, disabled, onEdit } = props
  if (list === undefined || list.length === 0) return null
  const off = new Set(control.value)
  const offByDefault = new Set(control.standard)
  // What is off but not on this host stays off. Sorted like the default, so going back to it is no change.
  const turn = (id: string, on: boolean): void => {
    onEdit(control.field, [...on ? [...off].filter(other => other !== id) : new Set([...off, id])].sort())
  }
  return (
    <SettingsGroup
      id={control.field}
      title={t(control.labelKey)}
      hint={control.hintKey === undefined ? undefined : t(control.hintKey)}
      startsFolded
      note={offText(t, list.filter(({ id }) => off.has(id)).map(({ id }) => titleOf(t, id)))}
    >
      {list.map(item => (
        <ToolSwitch
          key={item.id}
          t={t}
          item={item}
          on={!off.has(item.id)}
          onByDefault={!offByDefault.has(item.id)}
          disabled={disabled}
          onChange={on => turn(item.id, on)}
        />
      ))}
    </SettingsGroup>
  )
}
