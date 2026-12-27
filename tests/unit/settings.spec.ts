/** The field table is the one source of the settings; these check it holds together and that what is derived from it behaves. */
import { describe, expect, it } from 'vitest'
import { isFieldShown, TOOL_PLUS_FIELDS, TOOL_PLUS_GROUP_LABELS, TOOL_PLUS_SETTING_FIELDS, TOOL_PLUS_TABS, toolPlusField } from '../../src/config/fields.ts'
import { Config, resolveConfig } from '../../src/config/settings.ts'

describe('field table', () => {
  it.each(TOOL_PLUS_FIELDS.map(field => [field.name, field] as const))('%s can be rendered and gated', (_name, field) => {
    expect(TOOL_PLUS_GROUP_LABELS[field.group]).toBeTruthy()
    expect(TOOL_PLUS_TABS.filter(tab => tab.fields.includes(field.name)).map(tab => tab.id)).toEqual([field.tool])
    if (field.kind === 'select') expect(field.options?.map(option => option.value)).toContain(field.default)

    // A comparison table needs a cell for every option under every heading.
    if (field.comparison) for (const option of field.options ?? []) expect(option.traits).toHaveLength(field.comparison.points.length)
    if (field.kind === 'order') expect(field.options?.map(option => option.value)).toEqual(expect.arrayContaining([...field.default]))

    const { requiresEnabled, requiresDisabled, requiresSelect, hideWhenSelect, requiresOption } = field.visibility ?? {}
    for (const gate of [requiresEnabled, requiresDisabled]) {
      if (gate === undefined) continue
      expect(toolPlusField(gate)?.kind).toBe('boolean')
      // The switch must be on screen before what it reveals or hides.
      const order = TOOL_PLUS_FIELDS.map(other => other.name)
      expect(order.indexOf(gate)).toBeLessThan(order.indexOf(field.name))
    }
    for (const condition of [requiresSelect, hideWhenSelect, requiresOption]) {
      if (condition) expect(toolPlusField(condition.field)?.options?.map(option => option.value)).toEqual(expect.arrayContaining([condition.value].flat()))
    }
  })

  // What a group still shows once a setting has made the rest of it pointless.
  it.each([
    ['fetch', { browserReaderEnabled: false }, ['fetchEnabled', 'fetchMaxTimeoutSeconds', 'fetchReader', 'browserReaderEnabled']],
    ['fetch', { fetchEnabled: false }, ['fetchEnabled']],
    ['images', { imagesBlockImages: true }, ['imagesBlockImages']],
    ['editMode', { editMode: 'patch' }, ['editMode', 'editFuzzyMatch', 'editFuzzyThreshold']],
    ['editMode', { editMode: 'hashline' }, ['editMode', 'editEnforceSeenLines']],
    ['editMode', { editMode: 'apply_patch' }, ['editMode']],
    ['editMode', { editMode: 'sloppy' }, ['editMode']],
  ])('%s with %j shows only what still has a say', (group, set: Record<string, boolean | string>, shown) => {
    const valueOf = (name: string) => set[name] ?? toolPlusField(name)?.default
    expect(TOOL_PLUS_FIELDS.filter(field => field.group === group && isFieldShown(field, valueOf)).map(field => field.name)).toEqual(shown)
  })
})

describe('schema', () => {
  it('serves every setting as a live reference holding the table default', () => {
    // The settings service can only show and save fields whose schema is live.
    const parsed = Config({}) as unknown as Record<string, { get?: () => unknown }>
    expect(Object.fromEntries(Object.entries(parsed).map(([name, live]) => [name, live.get?.()])))
      .toEqual(Object.fromEntries(TOOL_PLUS_SETTING_FIELDS.map(field => [field.name, field.default])))
  })

  it('accepts a value an older version stored, and refuses an unknown one', () => {
    expect(resolveConfig(Config({ fetchReader: 'lynx' } as never)).fetchReader).toBe('auto')
    expect(() => Config({ fetchReader: 'nonsense' } as never)).toThrow()
    expect(() => Config({ compactionMethods: ['handoff', 'nonsense'] } as never)).toThrow()
  })
})

describe('resolveConfig', () => {
  it('gives the same result for a live entry and a plain document', () => {
    const document = { autoBackgroundMs: 5_000, editMode: 'hashline', readSummarizeEnabled: false } as const
    expect(resolveConfig(Config(document))).toEqual(resolveConfig(document))
    expect(resolveConfig(document)).toMatchObject(document)
  })

  it('groups the flat keys for the bash runtime', () => {
    const { outputTruncate } = resolveConfig({
      outputTruncateStrategy: 'lines', outputTruncateByteMode: 'head', outputTruncateByteHeadBytes: 64, outputTruncateLineTailLines: 200,
    })
    expect(outputTruncate).toMatchObject({ strategy: 'lines', bytes: { mode: 'head', headBytes: 64 }, lines: { tailLines: 200 } })
  })

  it('reads the compaction settings into what the engine works with', () => {
    const { compaction } = resolveConfig({
      compactionMethods: ['shake', 'handoff', 'shake'], compactionKeepTokens: -5, compactionSoftModel: 'router/vendor/model-1',
    })
    expect(compaction).toMatchObject({ enabled: false, methods: ['shake', 'handoff'], keepTokens: 0 })
    // 0 means no cap; a model name may contain slashes of its own.
    expect(compaction.soft).toEqual({ outputMaxChars: Infinity, includeThinking: true, model: { provider: 'router', model: 'vendor/model-1' } })
    expect(resolveConfig({ compactionMethods: [] }).compaction.methods).toEqual([])
    expect([undefined, 0, 3, 2.5, -1, 99].map(count => resolveConfig({ compactionRetryCount: count }).compaction.retries)).toEqual([5, 0, 3, 2, 0, 10])
    expect(resolveConfig({}).compaction.soft.model).toBeUndefined()
  })
})
