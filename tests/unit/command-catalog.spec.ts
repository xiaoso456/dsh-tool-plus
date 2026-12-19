import { describe, expect, it } from 'vitest'
import { KNOWN_BUILTIN_COUNT, OMP_PROCESS_COMMANDS, OMP_UTILITY_COMMANDS, PLUGIN_ADDED_COMMANDS, builtinOrigin } from '../../src/tools/bash/builtin-commands.ts'
import { buildCatalog, debugCommand, inspectShellEnv, parseProbeOutput, parseScanOutput, probeCommand, scanCommands, splitPathEntries } from '../../src/tools/bash/command-catalog.ts'

describe('builtin origin tables', () => {
  it('account for every builtin the panel expects', () => {
    const names = new Set([...PLUGIN_ADDED_COMMANDS, ...OMP_UTILITY_COMMANDS, ...OMP_PROCESS_COMMANDS])
    expect(names.size).toBe(PLUGIN_ADDED_COMMANDS.length + OMP_UTILITY_COMMANDS.length + OMP_PROCESS_COMMANDS.length)
    expect(KNOWN_BUILTIN_COUNT - names.size).toBe(59)
  })

  it('classifies by layer', () => {
    expect(builtinOrigin('zip')).toBe('new')
    expect(builtinOrigin('tree')).toBe('new')
    expect(builtinOrigin('awk')).toBe('omp')
    expect(builtinOrigin('cat')).toBe('omp')
    expect(builtinOrigin('nohup')).toBe('omp')
    expect(builtinOrigin('cd')).toBe('bash')
    expect(builtinOrigin('compgen')).toBe('bash')
  })
})

describe('parseScanOutput', () => {
  it('splits marker sections, merges OMP builtins, captures $PATH, and strips alias bodies', () => {
    const output = [
      '__TP_B__', 'cd',
      '__TP_O__', 'cat', 'rg',
      '__TP_C__', 'cd', 'ls.exe',
      '__TP_P__', '/usr/local/bin:/usr/bin',
      '__TP_F__', 'zip', 'conda',
      '__TP_A__', "alias ll='ls -l'", "alias g='git'",
      '__TP_END__',
    ].join('\n')
    const parsed = parseScanOutput(output)
    expect(parsed.builtins).toEqual(['cd', 'cat', 'rg'])
    expect(parsed.commands).toEqual(['cd', 'ls.exe'])
    expect(parsed.pathValue).toBe('/usr/local/bin:/usr/bin')
    expect(parsed.functions).toEqual(['zip', 'conda', 'll', 'g'])
  })
})

describe('splitPathEntries', () => {
  it('handles Windows semicolon and MSYS colon PATH formats', () => {
    expect(splitPathEntries('C:\\Windows\\System32;D:\\Tools', 'win32')).toEqual(['C:\\Windows\\System32', 'D:\\Tools'])
    expect(splitPathEntries('/c/Windows/System32:/d/Tools', 'win32')).toEqual(['C:\\Windows\\System32', 'D:\\Tools'])
    expect(splitPathEntries('/usr/local/bin:/usr/bin', 'linux')).toEqual(['/usr/local/bin', '/usr/bin'])
  })
})

describe('buildCatalog', () => {
  const raw = { builtins: ['cd', 'cat'], commands: ['cd', 'cat', 'rg', 'git'], functions: ['zip', 'conda'], aliases: [] }
  const system = (name: string) => (name === 'zip' || name === 'cd' || name === 'git' ? 'C:/bin/' + name + '.exe' : undefined)

  it('merges builtins, dsh-cmds functions, user functions and PATH names into one sorted list', () => {
    const catalog = buildCatalog(raw, {}, system)
    expect(catalog.entries.map(entry => entry.name)).toEqual(['zip', 'cat', 'cd', 'conda', 'git', 'rg'])
    expect(catalog.entries.find(e => e.name === 'zip')).toMatchObject({ origin: 'new', active: 'builtin', systemPath: 'C:/bin/zip.exe' })
    expect(catalog.counts).toEqual({ builtin: 3, system: 2, function: 1, custom: 0, total: 6 })
  })

  it('applies the three overrides and keeps the shadow path', () => {
    const catalog = buildCatalog(raw, { zip: { mode: 'custom', path: 'D:/tools/zip.exe' }, cd: { mode: 'system' } }, system)
    const zip = catalog.entries.find(entry => entry.name === 'zip')
    expect(zip).toMatchObject({ origin: 'custom', active: 'custom', customPath: 'D:/tools/zip.exe', systemPath: 'C:/bin/zip.exe' })
    const cd = catalog.entries.find(entry => entry.name === 'cd')
    expect(cd).toMatchObject({ origin: 'sys', active: 'system' })
    expect(catalog.counts.builtin).toBe(1)
  })

  it('lists an override for a name the shell does not report', () => {
    const catalog = buildCatalog(raw, { ghost: { mode: 'custom', path: 'D:/tools/ghost.exe' } }, system)
    expect(catalog.entries.find(entry => entry.name === 'ghost')).toMatchObject({ origin: 'custom', active: 'custom' })
  })
})

describe('scanCommands (live omp-shell)', () => {
  it('discovers bash builtins, OMP builtins, dsh-cmds, and live PATH executables', async () => {
    const catalog = await scanCommands(true)
    const byOrigin = {
      bash: catalog.entries.filter(e => e.origin === 'bash').length,
      omp: catalog.entries.filter(e => e.origin === 'omp').length,
      new: catalog.entries.filter(e => e.origin === 'new').length,
      sys: catalog.entries.filter(e => e.origin === 'sys').length,
    }
    expect(byOrigin.bash).toBeGreaterThanOrEqual(50)
    expect(byOrigin.omp).toBeGreaterThanOrEqual(80)
    expect(byOrigin.new).toBeGreaterThanOrEqual(10)
    expect(byOrigin.sys).toBeGreaterThan(50)
  }, 30_000)
})

describe('parseProbeOutput & live debugger', () => {
  it('parses structured type -a chain, resolved identity, and version exit code', () => {
    const raw = [
      '__TP_T__',
      'awk is a shell builtin',
      'awk is C:\\Program Files\\Git\\usr\\bin/awk',
      '__TP_V__',
      'awk',
      '__TP_X__',
      'awk 1.32.0',
      '__TP_C__0',
      '__TP_END__',
    ].join('\n')
    const parsed = parseProbeOutput(raw, 12)
    expect(parsed.resolutions).toEqual([
      { kind: 'builtin', detail: 'awk is a shell builtin', active: true },
      { kind: 'file', detail: 'awk is C:\\Program Files\\Git\\usr\\bin/awk', active: false },
    ])
    expect(parsed.resolved).toBe('awk')
    expect(parsed.versionLines).toEqual(['awk 1.32.0'])
    expect(parsed.versionExitCode).toBe(0)
    expect(parsed.durationMs).toBe(12)
  })

  it('collapses multi-line function definitions in type -a into a single resolution step', () => {
    const raw = [
      '__TP_T__',
      'bc is a function',
      'bc ()',
      '{',
      '    D:/code/node_modules/@xiaoso/dsh-tool-plus-cmds/bin/win32-x64/dsh-cmds.exe bc "$@"',
      '}',
      'bc is C:\\Program Files\\Git\\usr\\bin\\bc.exe',
      '__TP_V__',
      'bc',
      '__TP_X__',
      'dsh-cmds bc 0.1.0',
      '__TP_C__0',
      '__TP_END__',
    ].join('\n')
    const parsed = parseProbeOutput(raw, 8)
    expect(parsed.resolutions).toEqual([
      {
        kind: 'function',
        detail: 'bc is a function → D:/code/node_modules/@xiaoso/dsh-tool-plus-cmds/bin/win32-x64/dsh-cmds.exe bc "$@"',
        active: true,
      },
      {
        kind: 'file',
        detail: 'bc is C:\\Program Files\\Git\\usr\\bin\\bc.exe',
        active: false,
      },
    ])
  })

  it('probes awk live, runs debugCommand with stdin, and inspects shell env', async () => {
    const probed = await probeCommand('awk')
    expect(probed.resolutions[0]?.kind).toBe('builtin')
    expect(probed.resolutions[0]?.active).toBe(true)
    expect(probed.resolved).toBe('awk')

    const dbg = await debugCommand({
      name: 'awk',
      args: "'{s+=$2} END{print s}'",
      stdin: 'a 10\nb 25\n',
    })
    expect(dbg.primary.exitCode).toBe(0)
    expect(dbg.primary.output.trim()).toBe('35')

    const env = await inspectShellEnv()
    expect(env.pathEntries.length).toBeGreaterThan(0)
    expect(Array.isArray(env.overrides)).toBe(true)
  }, 30_000)
})
