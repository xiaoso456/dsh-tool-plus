/**
 * Every description the model reads, as registered: fully rendered, and silent
 * about tools and protocols that exist in OMP but not in DSH.
 */
import { describe, expect, it } from 'vitest'
import { resolveConfig, type Config } from '../../src/config/settings.ts'
import { registerAstEdit } from '../../src/tools/ast-edit/adapter/index.ts'
import { registerAstGrep } from '../../src/tools/ast-grep/adapter/index.ts'
import { registerEdit } from '../../src/tools/edit/adapter/index.ts'
import { registerGlob } from '../../src/tools/glob/adapter/index.ts'
import { registerGrep } from '../../src/tools/grep/adapter/index.ts'
import { registerRead } from '../../src/tools/read/adapter/index.ts'
import { renderOmpPrompt } from '../../src/tools/shared/omp-prompt.ts'
import { registerWrite } from '../../src/tools/write/adapter/index.ts'

type Register = (ctx: never, getConfig: () => ReturnType<typeof resolveConfig>) => unknown

function describeTool(register: Register, config: Config = {}): string {
  let description = ''
  const ctx = { tools: { register: (definition: { description: string }) => { description = definition.description; return () => {} } } }
  register(ctx as never, () => resolveConfig(config))
  return description
}

const TOOLS: Array<[label: string, register: Register, config?: Config]> = [
  ['read', registerRead],
  ['read in hashline mode', registerRead, { editMode: 'hashline' }],
  ['write', registerWrite],
  ['grep', registerGrep],
  ['glob', registerGlob],
  ['ast_grep', registerAstGrep],
  ['ast_edit', registerAstEdit],
  ...(['replace', 'patch', 'apply_patch', 'hashline', 'sloppy'] as const)
    .map((editMode): [string, Register, Config] => [`edit in ${editMode} mode`, registerEdit, { editMode }]),
]

it.each(TOOLS)('%s', (_label, register, config) => {
  const description = describeTool(register, config)
  expect(description.length).toBeGreaterThan(80)
  expect(description).not.toMatch(/\{\{|\{%|%\}|\}\}/)
  expect(description).not.toMatch(/\b(local|omp|xd|artifact|skill|memory):\/\/|\bscout\b|`find`|browser only|call `apply_patch`/)
})

it('edit only recommends ast_edit when that tool is registered', () => {
  expect(describeTool(registerEdit, { editMode: 'replace' })).not.toContain('ast_edit')
  expect(describeTool(registerEdit, { editMode: 'replace', astEditEnabled: true })).toContain('ast_edit')
})

describe('renderOmpPrompt', () => {
  it('refuses a template or an adaptation that no longer fits, instead of shipping the leftover', () => {
    expect(renderOmpPrompt('a{% if ON %}b{% else %}c{% endif %} old', { vars: { ON: true }, adapt: [['old', 'new']] })).toBe('ab new')
    expect(() => renderOmpPrompt('reworded', { adapt: [['old', 'new']] })).toThrow(/no longer contains: old/)
    expect(() => renderOmpPrompt('A {% if X %}x B')).toThrow()
  })
})
