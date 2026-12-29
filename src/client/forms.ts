/**
 * Generic staged-form model over the plugin's flat settings namespace,
 * shared by the Bash card and the Tool Plus settings section. A form stages
 * what the user types and writes it only on save; field definitions come from
 * the single-source table (`src/config/fields.ts`), so every surface renders
 * the same fields with the same defaults.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ToolPlusField, ToolPlusFieldValue } from '../config/fields.ts'
import type { FieldControl } from './rows.tsx'
import { readSession, writeSession } from './session-store.ts'

/** The flat settings document shape this form edits. */
export type ToolSettingsValue = Record<string, ToolPlusFieldValue | undefined>

type Snapshot = ConfigFormSnapshot<ToolSettingsValue>

/** One change to the document, as the Host takes it. */
type Operation = Parameters<ConfigForm<ToolSettingsValue>['mutate']>[0][number]

/** The form state a settings surface renders. */
export interface ToolForm {
  shell: SettingsFormShell
  /** Namespace sync state, so the page can show a skeleton or an explanation. */
  status: Snapshot['status']
  /** A stored draft was dropped because the document moved on underneath it. */
  draftDropped: boolean
  /** The control of every field, by field name. `action` fields have none. */
  controls: ReadonlyMap<string, FieldControl>
  /** Stage a value; a number is staged as the text in its box. */
  edit: (field: string, value: ToolPlusFieldValue) => void
  /** Stage "back to the default". */
  resetField: (field: string) => void
  /**
   * Write everything that is staged at once: the Host takes all of it or nothing.
   * @returns true when the Host accepted it.
   */
  save: () => Promise<boolean>
  /**
   * Write one field right away, for a dialog with a save button of its own.
   * What is staged for the other fields stays staged.
   * @returns true when the Host accepted the value.
   */
  commit: (field: string, value: ToolPlusFieldValue) => Promise<boolean>
  discard: () => void
}

/** A staged edit: the value, the text of a number box, or null for "back to the default". */
type Staged = Readonly<Record<string, ToolPlusFieldValue | null>>

/** What a staged edit does to the user document. */
type Outcome =
  | { readonly kind: 'invalid' }
  | { readonly kind: 'revert' }
  | { readonly kind: 'set'; readonly value: ToolPlusFieldValue }

function sameValue(a: unknown, b: unknown): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => item === b[index]))
}

/** Value a cleared field goes back to: the composition base when present, else the field's default. */
function baseOf(snap: Snapshot, field: ToolPlusField): ToolPlusFieldValue {
  return snap.base !== undefined && Object.hasOwn(snap.base as object, field.name)
    ? (snap.base as ToolSettingsValue)[field.name] ?? field.default
    : field.default
}

/** What the user's own document says about a field, or undefined when it says nothing. */
function storedOf(snap: Snapshot, field: ToolPlusField): ToolPlusFieldValue | undefined {
  return (snap.user as ToolSettingsValue | undefined)?.[field.name]
}

function isAllowed(value: number, bounds: ToolPlusField['wholeBetween']): boolean {
  return bounds === undefined || (Number.isInteger(value) && value >= bounds[0] && value <= bounds[1])
}

function outcomeOf(field: ToolPlusField, staged: ToolPlusFieldValue | null, base: ToolPlusFieldValue): Outcome {
  if (staged === null) return { kind: 'revert' }
  let value = staged
  if (field.kind === 'number') {
    const text = String(staged).trim()
    if (text === '') return { kind: 'revert' }
    value = Number(text)
    if (!Number.isFinite(value) || !isAllowed(value, field.wholeBetween)) return { kind: 'invalid' }
  }
  return sameValue(value, base) ? { kind: 'revert' } : { kind: 'set', value }
}

/** Whether carrying out `outcome` would change the user document. Invalid text counts: it is still the user's draft. */
function changesDocument(outcome: Outcome, stored: ToolPlusFieldValue | undefined): boolean {
  switch (outcome.kind) {
    case 'invalid': return true
    case 'revert': return stored !== undefined
    case 'set': return !sameValue(outcome.value, stored)
  }
}

/** `outcome` as an operation on the user document. */
function operationOf(field: string, outcome: Exclude<Outcome, { kind: 'invalid' }>): Operation {
  if (outcome.kind === 'revert') return { op: 'unset', path: [field] }
  const { value } = outcome
  return { op: 'set', path: [field], value: typeof value === 'object' ? [...value] : value }
}

function controlOf(field: ToolPlusField, snap: Snapshot, staged: Staged): FieldControl | undefined {
  const base = baseOf(snap, field)
  const edited = Object.hasOwn(staged, field.name)
  const outcome = edited ? outcomeOf(field, staged[field.name]!, base) : undefined
  const common = {
    field: field.name,
    labelKey: field.labelKey,
    hintKey: field.hintKey,
    tipKey: field.tipKey,
    overridden: outcome === undefined ? storedOf(snap, field) !== undefined : outcome.kind === 'set',
  }
  const value = edited ? staged[field.name] ?? base : snap.value?.[field.name] ?? base
  switch (field.kind) {
    // A staged number is shown exactly as typed. An emptied box stays empty and
    // shows the default as its placeholder, so the next key does not append to it.
    case 'number': return {
      ...common, kind: 'number',
      text: edited ? String(staged[field.name] ?? '') : String(value),
      placeholder: String(base),
      invalid: outcome?.kind === 'invalid',
      wholeBetween: field.wholeBetween,
    }
    case 'boolean': return { ...common, kind: 'boolean', checked: value === true }
    case 'select':
    case 'model': return { ...common, kind: field.kind, value: String(value), options: field.options ?? [] }
    case 'text': return { ...common, kind: 'text', value: String(value) }
    case 'order': return { ...common, kind: 'order', value: value as readonly string[], options: field.options ?? [], comparison: field.comparison }
    case 'tools': return { ...common, kind: 'tools', value: value as readonly string[], standard: base as readonly string[] }
    // Not part of the staged form: the section renders its own button row.
    case 'action': return undefined
  }
}

/** One persisted draft: the staged values plus the baseline they were typed against. */
interface StoredDraft {
  version: number
  /** Namespace revision at staging time (the document's "version"). */
  revision: number | undefined
  /** Serialized composition layer — the values a cleared field reverts to. */
  base: string
  staged: Staged
}

/**
 * What reading the parked draft produced.
 * `pending` = the namespace is not readable yet, so there is no baseline to judge it by.
 */
type DraftInspection =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'dropped' }
  | { kind: 'ready'; staged: Staged }

/** Draft format version, bumped whenever the stored shape changes. */
const DRAFT_VERSION = 2

function baseStamp(snap: Snapshot): string {
  try {
    return JSON.stringify(snap.base ?? null)
  } catch {
    return ''
  }
}

/**
 * Read the parked draft against the current baseline. A draft survives only
 * while both the namespace revision and the composition layer it was typed
 * over are unchanged; anything else means the document moved on and the
 * staged text would write stale values over newer ones.
 */
function inspectDraft(key: string, snap: Snapshot): DraftInspection {
  if (snap.status !== 'ready') return { kind: 'pending' }
  const parsed = readSession(key) as StoredDraft | null | undefined
  if (parsed === null) return { kind: 'none' }
  if (parsed?.version !== DRAFT_VERSION || parsed.revision !== snap.revision || parsed.base !== baseStamp(snap)) {
    return { kind: 'dropped' }
  }
  return { kind: 'ready', staged: parsed.staged }
}

/**
 * Drop the staged entries this save committed, keeping anything the user
 * changed while the write was in flight — same field, different value means it
 * was edited after the snapshot and has not been written yet.
 */
function unsaved(staged: Staged, submitted: Staged): Staged {
  return Object.fromEntries(Object.entries(staged).filter(([field, value]) => !Object.hasOwn(submitted, field) || submitted[field] !== value))
}

/**
 * Stage edits over the shared configuration form; only a Save writes the document.
 * @param scope - the `tool-plus` entry's shared configuration form (`ctx.configForms`).
 * @param fields - the fields this surface edits (single-source table slice).
 * @param draftKey - sessionStorage key for the unsaved draft; the section unmounts
 *   when the user leaves the page, so staged edits are parked here and restored
 *   only while the document baseline they were typed against still stands.
 * @returns the form state and its write actions.
 */
export function useToolForm(scope: ConfigForm<ToolSettingsValue>, fields: readonly ToolPlusField[], draftKey: string): ToolForm {
  const [snap, setSnap] = useState<Snapshot>(() => scope.getSnapshot())
  // Read the parked draft once, synchronously, so a restore never flashes the
  // defaults first. A pending read is settled by the effect below.
  const inspected = useRef<DraftInspection | null>(null)
  if (inspected.current === null) inspected.current = inspectDraft(draftKey, scope.getSnapshot())
  const first = inspected.current
  const [staged, setStaged] = useState<Staged>(() => first.kind === 'ready' ? first.staged : {})
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [draftDropped, setDraftDropped] = useState(() => first.kind === 'dropped')
  // False while a parked draft is still waiting for the namespace to load: skip
  // persistence until then, so the first commit cannot clear a draft that the
  // restore is about to adopt.
  const [draftSettled, setDraftSettled] = useState(first.kind !== 'pending')

  useEffect(() => scope.subscribe(() => {
    setSnap(scope.getSnapshot())
    setFailed(false)
  }), [scope])

  const writable = snap.writable
  const controls = useMemo(() => new Map(fields.flatMap((field) => {
    const control = controlOf(field, snap, staged)
    return control === undefined ? [] : [[field.name, control] as const]
  })), [fields, snap, staged])
  /** The staged edits that would change the document. */
  const pending = useMemo(() => fields.flatMap((field) => {
    if (!Object.hasOwn(staged, field.name)) return []
    const outcome = outcomeOf(field, staged[field.name]!, baseOf(snap, field))
    return changesDocument(outcome, storedOf(snap, field)) ? [{ field: field.name, outcome }] : []
  }), [fields, snap, staged])
  const dirty = pending.length > 0
  const invalid = pending.some(({ outcome }) => outcome.kind === 'invalid')

  // The namespace can still be loading on the first mount (page reloaded on
  // this section): settle the parked draft as soon as a baseline exists.
  useEffect(() => {
    if (inspected.current === null || inspected.current.kind !== 'pending') return
    const found = inspectDraft(draftKey, snap)
    if (found.kind === 'pending') return
    inspected.current = found
    if (found.kind === 'ready') setStaged(found.staged)
    else if (found.kind === 'dropped') setDraftDropped(true)
    setDraftSettled(true)
  }, [snap, draftKey])

  // A dropped draft is reported once and removed; never leave it around to be
  // judged again against an even newer baseline.
  useEffect(() => {
    if (!draftDropped) return
    writeSession(draftKey, null)
  }, [draftDropped, draftKey])

  // Park the draft on every staged change so leaving the page (the host
  // unmounts this section on a nav switch) cannot silently drop it. Only a
  // dirty form is parked — a clean one clears the slot.
  useEffect(() => {
    if (!draftSettled || snap.status !== 'ready') return
    writeSession(draftKey, dirty ? { version: DRAFT_VERSION, revision: snap.revision, base: baseStamp(snap), staged } satisfies StoredDraft : null)
  }, [draftSettled, snap, dirty, staged, draftKey])

  const stage = useCallback((field: string, value: ToolPlusFieldValue | null) => {
    setFailed(false)
    setStaged(prev => ({ ...prev, [field]: value }))
  }, [])
  const resetField = useCallback((field: string) => { stage(field, null) }, [stage])

  const commit = useCallback(async (name: string, value: ToolPlusFieldValue): Promise<boolean> => {
    const field = fields.find(candidate => candidate.name === name)
    if (!writable || field === undefined) return false
    const outcome = outcomeOf(field, value, baseOf(snap, field))
    if (outcome.kind === 'invalid') return false
    try {
      if (changesDocument(outcome, storedOf(snap, field)) && !await scope.mutate([operationOf(name, outcome)])) return false
    } catch {
      return false
    }
    setStaged(({ [name]: _written, ...others }) => others)
    return true
  }, [fields, snap, writable, scope])

  const save = useCallback(async (): Promise<boolean> => {
    if (!writable || invalid) return false
    // Snapshot what this save submits: anything typed while the write is in
    // flight must stay staged (and dirty), not be wiped by the cleanup below.
    const submitted = staged
    setSaving(true)
    setFailed(false)
    // All in one write: each takes the Host over a second, however little changes.
    const operations = pending.flatMap(({ field, outcome }) => outcome.kind === 'invalid' ? [] : [operationOf(field, outcome)])
    let accepted: boolean
    try {
      accepted = operations.length === 0 || await scope.mutate(operations)
    } catch {
      accepted = false
    } finally {
      setSaving(false)
    }
    // When the document did not take the values, keep every one staged, so the
    // failure message ("kept for you to correct") stays true.
    if (accepted) setStaged(prev => unsaved(prev, submitted))
    else setFailed(true)
    return accepted
  }, [scope, writable, invalid, staged, pending])

  const discard = useCallback(() => {
    setFailed(false)
    setStaged({})
  }, [])

  const shell: SettingsFormShell = { available: snap.status === 'ready', writable, dirty, invalid, saving, failed }
  return { shell, status: snap.status, draftDropped, controls, edit: stage, resetField, save, commit, discard }
}
