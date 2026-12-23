/**
 * On Windows the shell's `/tmp` is the user's temp directory. The file tools
 * have to land in the same place, and must leave every native spelling alone.
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../src/config/settings.ts'
import { closeSessionShells, executeBash } from '../../src/tools/bash/bash-executor.ts'
import { executeEditTool } from '../../src/tools/edit/adapter/index.ts'
import { executeGlobTool } from '../../src/tools/glob/adapter/index.ts'
import { executeGrepTool } from '../../src/tools/grep/adapter/index.ts'
import { formatPathRelativeToCwd } from '../../src/tools/omp/tools/path-utils.ts'
import { executeReadTool } from '../../src/tools/read/adapter/index.ts'
import { normalizeWindowsUnixTmpPath, resolveWindowsTempDir } from '../../src/tools/shared/windows-tmp-path.ts'
import { executeWriteTool } from '../../src/tools/write/adapter/index.ts'
import { execFor, tempDir } from '../support/tool-fixtures.ts'

const TEMP = 'C:\\Users\\test\\Temp'

it.each([
  ['/tmp', TEMP],
  ['/tmp/a\\b', `${TEMP}\\a\\b`],
  ['/tmp/./x/../a', `${TEMP}\\a`],
  // Not under /tmp after folding, or not that directory at all.
  ...['/tmp/..', '/tmp/../x', '/tmpfoo', '/TMP', 'C:\\tmp\\x', 'C:/tmp/x', '\\tmp\\x', '//tmp/x', '//server/share/tmp'].map(same => [same, same]),
])('%s becomes %s', (input, expected) => {
  expect(normalizeWindowsUnixTmpPath(input!, { platform: 'win32', tempDir: TEMP })).toBe(expected)
  expect(normalizeWindowsUnixTmpPath(input!, { platform: 'linux', tempDir: TEMP })).toBe(input)
})

it.each([
  [{ TMP: 'C:\\T1', TEMP: 'C:\\T2' }, 'C:\\T1'],
  [{ TMP: '%TEMP%', TEMP: 'C:\\T2' }, 'C:\\T2'],
  [{}, path.win32.normalize(os.tmpdir())],
])('the temp directory for %j is %s', (env, expected) => {
  expect(resolveWindowsTempDir(env)).toBe(expected)
})

describe.skipIf(process.platform !== 'win32')('on Windows', () => {
  it('the shell and every file tool agree on what /tmp is', async () => {
    const real = fs.mkdtempSync(path.join(resolveWindowsTempDir(), 'tool-plus-tmp-'))
    const alias = `/tmp/${path.basename(real)}`
    const exec = execFor(tempDir())
    const cfg = resolveConfig({ writeBackend: 'native' })
    const shell = { sessionKey: alias }
    try {
      expect((await executeBash(`printf from-shell > ${alias}/a.txt`, shell)).exitCode).toBe(0)
      expect((await executeReadTool(exec, cfg, { path: `${alias}/a.txt` }, undefined as never)).text).toContain('from-shell')
      expect((await executeGrepTool(exec, cfg, { pattern: 'from-shell', path: alias })).matchCount).toBe(1)
      expect((await executeGlobTool(exec, cfg, { path: `${alias}/*.txt` })).text).toContain('a.txt')

      await executeEditTool(exec, cfg, { file_path: `${alias}/a.txt`, old_string: 'shell', new_string: 'edit' }, null)
      await executeWriteTool(exec, cfg, { path: `${alias}/b.txt`, content: ' from-write' }, null)
      expect((await executeBash(`cat ${alias}/a.txt ${alias}/b.txt`, shell)).output).toContain('from-edit from-write')
      expect(formatPathRelativeToCwd(alias, tempDir())).toBe(real.replaceAll('\\', '/'))
    } finally {
      closeSessionShells(alias)
      fs.rmSync(real, { recursive: true, force: true })
    }
  })
})
