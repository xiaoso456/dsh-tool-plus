/** Which shell commands are sent to a dedicated tool instead, when the interceptor is on. */
import { describe, expect, it } from 'vitest'
import { checkBashInterception } from '../../src/tools/bash/bash-interceptor.ts'

const TOOLS = ['read', 'grep', 'glob', 'edit', 'write', 'bash']

describe('checkBashInterception', () => {
  it.each([
    ['cat foo.txt', 'read'],
    ['cd x && cat y', 'read'],
    ['FOO=1 grep pattern file', 'grep'],
    ['find . -name "*.ts"', 'glob'],
    ['sed -i s/a/b/ file.txt', 'edit'],
    ['echo hi > file.txt', 'write'],
    ['nohup node server.js &', 'bash'],
    ['npm run dev', 'bash'],
    ['docker compose up', 'bash'],
    ['pytest --watch', 'bash'],
  ])('%s → %s', (command, suggestedTool) => {
    const result = checkBashInterception(command, TOOLS)
    expect(result).toMatchObject({ block: true, suggestedTool })
    expect(result.message).toContain(suggestedTool === 'bash' ? 'async: true' : `\`${suggestedTool}\``)
  })

  it.each([
    ['npm run build', TOOLS],
    ['curl https://example.com/data.json | cat', TOOLS],
    ['echo x | grep y', TOOLS],
    ['cat foo.txt', ['edit']],
  ])('%s with %j is left alone', (command, tools) => {
    expect(checkBashInterception(command, tools).block).toBe(false)
  })
})
