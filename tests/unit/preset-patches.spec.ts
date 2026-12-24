/**
 * The two shipped preset patches are generated from the official ones. The delta is restated here
 * by hand on purpose: undoing it must give back the official file, whatever the generator does.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
/** The entry-list dialect's `!!js`. Only compared, never evaluated. */
const JS_TAG = { tag: 'tag:yaml.org,2002:js', resolve: (source: string) => ({ __jsExpr: source }) }

interface Row { id: string; name: string; disabled?: unknown; config?: unknown }
interface Declaration { id: string; name: string; config: { id: string; plugins: Row[] } }

function declarationIn(file: string): Declaration {
  const document = parse(readFileSync(`${ROOT}presets/${file}.patch.yml`, 'utf8'), { schema: 'core', customTags: [JS_TAG] }) as [{ insert: [Declaration] }]
  return document[0].insert[0]
}

/** Our compaction runs the official code until it is switched on, so its rows only change their module. */
const OUR_COMPACTION: Record<string, string> = {
  '@xiaoso/dsh-tool-plus/compaction': '@deepseek-ai/dsh-compaction-basic',
  '@xiaoso/dsh-tool-plus/tool-result-pruner': '@deepseek-ai/dsh-compaction-tool-result-pruner',
}
function withOfficialCompaction(row: Row): Row {
  if (row.id !== 'compaction') return row
  const rows = row.config as Row[]
  expect(rows.map(({ name }) => name)).toEqual(expect.arrayContaining(Object.keys(OUR_COMPACTION)))
  return { ...row, config: rows.map(inner => ({ ...inner, name: OUR_COMPACTION[inner.name] ?? inner.name })) }
}

describe('shipped preset patches', () => {
  it('are what the generator produces', () => {
    expect(() => execFileSync(process.execPath, ['scripts/build-preset-patches.mjs', '--check'], { cwd: ROOT, stdio: 'pipe' })).not.toThrow()
  })

  it.each([['tool-plus-standard', 'standard'], ['tool-plus-ptc', 'ptc']])('%s is the official %s without our tools\' rivals', (id, official) => {
    const ours = declarationIn(id)
    expect(ours).toMatchObject({ id: `preset-${id}`, name: '@deepseek-ai/dsh-agent-preset', config: { id } })

    const theirs = declarationIn(`baseline/${official}`).config.plugins
    const [doc, ...rest] = [
      ...ours.config.plugins.filter(row => row.id === 'tool-plus'),
      ...ours.config.plugins.filter(row => row.id !== 'tool-plus'),
    ]
    expect(doc).toEqual({ id: 'tool-plus', name: '@xiaoso/dsh-tool-plus', disabled: true })
    expect(rest.map(withOfficialCompaction)).toEqual(theirs
      .filter(row => !['tool-bash', 'tool-fs', 'tool-fs-search'].includes(row.id))
      .map(row => (row.id === 'tool-pwsh' ? { ...row, disabled: true } : row)))
  })
})
