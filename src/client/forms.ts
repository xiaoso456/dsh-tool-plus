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

/** The flat settings document shape this form edits. */
export type ToolSettingsValue = Record<string, ToolPlusFieldValue | undefined>

type Snapshot = ConfigFormSnapshot<ToolSettingsValue>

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
  /** @returns true when the Host accepted every submitted field. */
  save: () => Promise<boolean>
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

function outcomeOf(field: ToolPlusField, staged: ToolPlusFieldValue | null, base: ToolPlusFieldValue): Outcome {
  if (staged === null) return { kind: 'revert' }
  let value = staged
  if (field.kind === 'number') {
    const text = String(staged).trim()
    if (text === '') return { kind: 'revert' }
    value = Number(text)
    if (!Number.isFinite(value)) return { kind: 'invalid' }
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
    }
    case 'boolean': return { ...common, kind: 'boolean', checked: value === true }
    case 'select':
    case 'model': return { ...common, kind: field.kind, value: String(value), options: field.options ?? [] }
    case 'order': return { ...common, kind: 'order', value: value as readonly string[], options: field.options ?? [], comparison: field.comparison }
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

function draftStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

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
  const store = draftStorage()
  if (store === null) return { kind: 'none' }
  let raw: string | null
  try {
    raw = store.getItem(key)
  } catch {
    return { kind: 'none' }
  }
  if (raw === null) return { kind: 'none' }
  let parsed: StoredDraft
  try {
    parsed = JSON.parse(raw) as StoredDraft
  } catch {
    return { kind: 'dropped' }
  }
  if (parsed.version !== DRAFT_VERSION || parsed.revision !== snap.revision || parsed.base !== baseStamp(snap)) {
    return { kind: 'dropped' }
  }
  return { kind: 'ready', staged: parsed.staged }
}

function clearDraft(key: string): void {
  const store = draftStorage()
  if (store === null) return
  try {
    store.removeItem(key)
  } catch {
    // Storage disabled or full: nothing to clear.
  }
}

function writeDraft(key: string, draft: StoredDraft): void {
  const store = draftStorage()
  if (store === null) return
  try {
    store.setItem(key, JSON.stringify(draft))
  } catch {
    // Quota exceeded: the in-memory draft still works for this mount.
  }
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
    clearDraft(draftKey)
  }, [draftDropped, draftKey])

  // Park the draft on every staged change so leaving the page (the host
  // unmounts this section on a nav switch) cannot silently drop it. Only a
  // dirty form is parked — a clean one clears the slot.
  useEffect(() => {
    if (!draftSettled || snap.status !== 'ready') return
    if (!dirty) {
      clearDraft(draftKey)
      return
    }
    writeDraft(draftKey, { version: DRAFT_VERSION, revision: snap.revision, base: baseStamp(snap), staged })
  }, [draftSettled, snap, dirty, staged, draftKey])

  const stage = useCallback((field: string, value: ToolPlusFieldValue | null) => {
    setFailed(false)
    setStaged(prev => ({ ...prev, [field]: value }))
  }, [])
  const resetField = useCallback((field: string) => { stage(field, null) }, [stage])

  const save = useCallback(async (): Promise<boolean> => {
    if (!writable || invalid) return false
    // Snapshot what this save submits: anything typed while the writes are in
    // flight must stay staged (and dirty), not be wiped by the cleanup below.
    const submitted = staged
    setSaving(true)
    setFailed(false)
    let accepted = true
    try {
      for (const { field, outcome } of pending) {
        accepted = (outcome.kind === 'set' ? await scope.set(field, outcome.value) : await scope.unset(field)) && accepted
      }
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
  return { shell, status: snap.status, draftDropped, controls, edit: stage, resetField, save, discard }
}
