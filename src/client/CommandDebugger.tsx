/**
 * Terminal-cockpit command debugger (resolution chain + inline prompt + presets +
 * collapsible stdin + A/B system comparison) and live omp-shell environment view.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import {
  COMMAND_DEBUG_ENDPOINT,
  COMMAND_ENV_ENDPOINT,
  type CommandDebugRunResult,
  type CommandDebugValue,
  type CommandEntryValue,
  type CommandEnvValue,
  type CommandProbeValue,
} from '../rpc/commands.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import type { BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

interface DebugPreset {
  label: string
  args: string
  stdin?: string
}

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole))
}

function presetsFor(name: string): readonly DebugPreset[] {
  switch (name) {
    case 'awk':
      return [
        { label: '--version', args: '--version' },
        { label: '{print $2}', args: "'{print $2}'", stdin: 'apple 120\nbanana 85\ncherry 240\n' },
        { label: 'sum', args: "'{s+=$2} END{print \"total=\" s}'", stdin: 'apple 120\nbanana 85\ncherry 240\n' },
      ]
    case 'jq':
      return [
        { label: '--version', args: '--version' },
        { label: '.items[].name', args: "'.items[].name'", stdin: '{"items":[{"name":"awk","ms":18},{"name":"sed","ms":12}]}\n' },
      ]
    case 'bc':
      return [
        { label: '--version', args: '--version' },
        { label: 'scale=6', args: '-l', stdin: 'scale=6; 355 / 113\n' },
        { label: '2^32', args: '', stdin: '2^32\n' },
      ]
    case 'sed':
      return [
        { label: '--version', args: '--version' },
        { label: 's/foo/bar/g', args: "'s/foo/bar/g'", stdin: 'foo 1\nfoo 2\n' },
      ]
    case 'grep':
      return [
        { label: '--version', args: '--version' },
        { label: '-n error', args: '-n error', stdin: 'ok line\nerror: failed\ndone\n' },
      ]
    case 'wc':
      return [
        { label: '-l', args: '-l', stdin: 'alpha\nbeta\ngamma\n' },
        { label: '--version', args: '--version' },
      ]
    case 'sort':
      return [
        { label: '-n', args: '-n', stdin: '42\n7\n100\n13\n' },
        { label: '--version', args: '--version' },
      ]
    default:
      return [
        { label: '--version', args: '--version' },
        { label: '--help', args: '--help' },
      ]
  }
}

function copyText(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {})
    return
  }
  if (typeof document === 'undefined') return
  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  ta.select()
  try { document.execCommand('copy') } catch { /* ignore */ }
  document.body.removeChild(ta)
}

function OutputPane(props: {
  t: Translate
  result: CommandDebugRunResult
}): ReactNode {
  const { t, result } = props
  const [copied, setCopied] = useState(false)
  const exitOk = result.exitCode === 0

  useEffect(() => {
    setCopied(false)
  }, [result])

  const handleCopy = () => {
    copyText(result.output)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="tpc-termOutBody">
      <div className="tpc-termOutMeta">
        <div className="tpc-dbgMeta">
          <span className="tpc-termExit" data-tone={exitOk ? 'ok' : 'err'}>
            {fill(t('cmdDbgExit'), { code: result.exitCode ?? '?' })}
          </span>
          <span className="tpc-termMs">{result.durationMs} ms</span>
          {result.timedOut ? <span className="tpc-termExit" data-tone="err">{t('cmdDbgTimeout')}</span> : null}
          {result.truncated ? <span className="tpc-termExit" data-tone="warn">{t('cmdDbgTruncated')}</span> : null}
        </div>
        <button type="button" className="tpc-termCopy" onClick={handleCopy}>
          {copied ? t('cmdDbgCopied') : t('cmdDbgCopy')}
        </button>
      </div>
      <pre className="tpc-termPre">{result.output.length > 0 ? result.output : t('cmdDbgEmptyOut')}</pre>
    </div>
  )
}

/** Terminal-cockpit debugger: resolution header + unified prompt + presets + stdin + output/A-B diff. */
export function CommandDebugger(props: {
  t: Translate
  entry: CommandEntryValue
  activeSummary: string
  probe: CommandProbeValue | null
  probeError: string | null
  probing: boolean
  onProbe: () => void
}): ReactNode {
  const { t, entry, activeSummary, probe, probeError, probing, onProbe } = props
  const presets = useMemo(() => presetsFor(entry.name), [entry.name])
  const [args, setArgs] = useState('--version')
  const [stdinOpen, setStdinOpen] = useState(false)
  const [stdin, setStdin] = useState('')
  const [chainOpen, setChainOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [debugResult, setDebugResult] = useState<CommandDebugValue | null>(null)

  useEffect(() => {
    setArgs('--version')
    setStdin('')
    setStdinOpen(false)
    setChainOpen(false)
    setRunError(null)
    setDebugResult(null)
  }, [entry.name])

  // Auto-open chain when a fresh probe lands (e.g. user clicked top-right "试跑").
  useEffect(() => {
    if (probe !== null && probe.resolutions.length > 0) {
      setChainOpen(true)
    }
  }, [probe])

  const canCompare = entry.systemPath !== undefined && !(entry.origin === 'sys' && entry.active === 'path')

  const execute = useCallback(async (
    compareWithSystem: boolean,
    override?: { args: string; stdin: string },
  ): Promise<void> => {
    const runArgs = override !== undefined ? override.args : args
    const runStdin = override !== undefined ? override.stdin : stdin
    setRunning(true)
    setRunError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_DEBUG_ENDPOINT, {
        name: entry.name,
        args: runArgs,
        ...(runStdin.length > 0 ? { stdin: runStdin } : {}),
        ...(compareWithSystem && entry.systemPath !== undefined
          ? { compareWithSystem: true, systemPath: entry.systemPath }
          : {}),
      })
      if (!result.ok) {
        setRunError(result.error.message)
        return
      }
      setDebugResult(result.value as CommandDebugValue)
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error))
    } finally {
      setRunning(false)
    }
  }, [entry.name, entry.systemPath, args, stdin])

  const toggleChain = () => {
    if (!chainOpen && probe === null && !probing) {
      onProbe()
    }
    setChainOpen(open => !open)
  }

  const activeStep = probe?.resolutions.find(step => step.active) ?? probe?.resolutions[0]
  const shadowedCount = probe !== null
    ? probe.resolutions.filter(step => !step.active).length
    : (canCompare ? 1 : 0)
  const headerTarget = activeStep?.detail
    ?? (entry.customPath ?? (entry.origin === 'sys' ? (entry.systemPath ?? 'PATH') : activeSummary))

  const outputsMatch = debugResult?.systemCompare !== undefined
    && debugResult.primary.output.replace(/\r\n/g, '\n').trim() === debugResult.systemCompare.output.replace(/\r\n/g, '\n').trim()
    && debugResult.primary.exitCode === debugResult.systemCompare.exitCode

  return (
    <div className="tpc-term">
      {/* Integrated resolution status bar */}
      <div className="tpc-termHead">
        <button type="button" className="tpc-termHeadMain" onClick={toggleChain}>
          <span className="tpc-termDot" />
          <span className="tpc-termHeadLabel">{t('cmdDbgActiveLabel')}:</span>
          <span className="tpc-termHeadTarget">{headerTarget}</span>
          {shadowedCount > 0 ? (
            <span className="tpc-termShadowPill">{fill(t('cmdDbgShadowCount'), { count: shadowedCount })}</span>
          ) : null}
        </button>
        <button type="button" className="tpc-termHeadToggle" onClick={toggleChain}>
          {probing
            ? t('cmdProbing')
            : chainOpen
              ? `${t('cmdDbgChainHide')} ▴`
              : `${t('cmdDbgChainToggle')} ▾`}
        </button>
      </div>

      {/* Collapsible type -a resolution chain drawer */}
      {chainOpen ? (
        <div className="tpc-termChain">
          {probeError !== null ? (
            <p className="tpc-toast" data-tone="error">{probeError}</p>
          ) : probing && probe === null ? (
            <span className="tpc-note">{t('cmdProbing')}</span>
          ) : probe !== null && probe.resolutions.length > 0 ? (
            <>
              {probe.resolutions.map((step, index) => (
                <div className="tpc-termChainRow" key={index} data-active={step.active ? 'true' : undefined}>
                  <span className="tpc-termChainIdx">#{index + 1}</span>
                  <span className="tpc-termChainKind" data-active={step.active ? 'true' : undefined}>
                    {step.active ? t('cmdResWinner') : t('cmdResShadowed')}
                  </span>
                  <code className="tpc-termChainPath">{step.detail}</code>
                </div>
              ))}
              {probe.resolved.length > 0 ? (
                <div className="tpc-termChainMeta">
                  <span>{t('cmdResCommandV')}: <code>{probe.resolved}</code></span>
                  <span>{probe.durationMs} ms</span>
                </div>
              ) : null}
            </>
          ) : (
            <span className="tpc-note">{activeSummary}</span>
          )}
        </div>
      ) : null}

      {/* Unified terminal prompt line */}
      <div className="tpc-termPrompt">
        <span className="tpc-termDollar" aria-hidden="true">$</span>
        <span className="tpc-termCmd">{entry.name}</span>
        <input
          className="tpc-termInput"
          value={args}
          spellCheck={false}
          placeholder={t('cmdDbgArgsPlaceholder')}
          onChange={event => setArgs(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !running) {
              event.preventDefault()
              void execute(false)
            }
          }}
        />
        <div className="tpc-termActions">
          {canCompare ? (
            <button
              type="button"
              className="tpc-termBtn"
              disabled={running}
              onClick={() => { void execute(true) }}
            >
              {t('cmdDbgCompare')}
            </button>
          ) : null}
          <button
            type="button"
            className="tpc-termRunBtn"
            disabled={running}
            onClick={() => { void execute(false) }}
          >
            <span>{running ? t('cmdDbgRunning') : t('cmdDbgRun')}</span>
            {!running ? <span className="tpc-termEnter" aria-hidden="true">↵</span> : null}
          </button>
        </div>
      </div>

      {/* Compact presets + stdin toggle strip */}
      <div className="tpc-termStrip">
        <div className="tpc-termPresets">
          <span className="tpc-termStripLabel">{t('cmdDbgPresets')}</span>
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="tpc-termChip"
              disabled={running}
              onClick={() => {
                const nextStdin = preset.stdin ?? ''
                setArgs(preset.args)
                setStdin(nextStdin)
                setStdinOpen(nextStdin.length > 0)
                void execute(false, { args: preset.args, stdin: nextStdin })
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="tpc-termStdinBtn"
          data-open={stdinOpen ? 'true' : undefined}
          onClick={() => setStdinOpen(open => !open)}
        >
          <span>{stdinOpen ? t('cmdDbgStdinHide') : t('cmdDbgStdinShow')}</span>
          {!stdinOpen && stdin.length > 0 ? <span className="tpc-termStdinDot" /> : null}
        </button>
      </div>

      {/* Seamless collapsible stdin drawer */}
      {stdinOpen ? (
        <div className="tpc-termStdin">
          <div className="tpc-termStdinHead">
            <span>STDIN</span>
            {stdin.length > 0 ? (
              <button type="button" className="tpc-termCopy" onClick={() => setStdin('')}>
                {t('cmdDbgStdinClear')}
              </button>
            ) : null}
          </div>
          <textarea
            className="tpc-termTextarea"
            rows={3}
            value={stdin}
            spellCheck={false}
            placeholder={t('cmdDbgStdinPlaceholder')}
            onChange={event => setStdin(event.target.value)}
          />
        </div>
      ) : null}

      {/* Seamless output viewport */}
      <div className="tpc-termOut">
        {runError !== null ? (
          <p className="tpc-toast" data-tone="error">{runError}</p>
        ) : debugResult !== null ? (
          debugResult.systemCompare !== undefined ? (
            <div className="tpc-termCompare">
              <div className="tpc-termCompareHead">
                <span className="tpc-termCompareVerdict" data-match={outputsMatch ? 'true' : 'false'}>
                  {outputsMatch ? `✓ ${t('cmdDbgMatch')}` : `△ ${t('cmdDbgDiff')}`}
                </span>
                <span className="tpc-termMs">
                  {debugResult.primary.durationMs} ms vs {debugResult.systemCompare.durationMs} ms
                </span>
              </div>
              <div className="tpc-dbgCompareGrid">
                <div className="tpc-termPane" data-accent="true">
                  <div className="tpc-termPaneHead">
                    <span className="tpc-termPaneTitle">{fill(t('cmdDbgPrimary'), { name: entry.name })}</span>
                    <span className="tpc-termMs">
                      {fill(t('cmdDbgExit'), { code: debugResult.primary.exitCode ?? '?' })} · {debugResult.primary.durationMs} ms
                    </span>
                  </div>
                  <pre className="tpc-termPre">{debugResult.primary.output.length > 0 ? debugResult.primary.output : t('cmdDbgEmptyOut')}</pre>
                </div>
                <div className="tpc-termPane">
                  <div className="tpc-termPaneHead">
                    <span className="tpc-termPaneTitle">{fill(t('cmdDbgSystem'), { path: entry.systemPath ?? 'PATH' })}</span>
                    <span className="tpc-termMs">
                      {fill(t('cmdDbgExit'), { code: debugResult.systemCompare.exitCode ?? '?' })} · {debugResult.systemCompare.durationMs} ms
                    </span>
                  </div>
                  <pre className="tpc-termPre">{debugResult.systemCompare.output.length > 0 ? debugResult.systemCompare.output : t('cmdDbgEmptyOut')}</pre>
                </div>
              </div>
            </div>
          ) : (
            <OutputPane t={t} result={debugResult.primary} />
          )
        ) : probe !== null && probe.versionLines.length > 0 ? (
          <OutputPane
            t={t}
            result={{
              output: probe.versionLines.join('\n'),
              exitCode: probe.versionExitCode,
              durationMs: probe.durationMs,
              timedOut: false,
              truncated: false,
            }}
          />
        ) : (
          <div className="tpc-termIdle">{t('cmdDbgIdleHint')}</div>
        )}
      </div>
    </div>
  )
}

/** Live omp-shell environment view + arbitrary pipeline eval sandbox. */
export function ShellEnvView(props: { t: Translate }): ReactNode {
  const { t } = props
  const [env, setEnv] = useState<CommandEnvValue | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [script, setScript] = useState("printf 'a 10\\nb 20\\na 5\\n' | awk '{s[$1]+=$2} END{for(k in s) print k, s[k]}'")
  const [evalRunning, setEvalRunning] = useState(false)
  const [evalError, setEvalError] = useState<string | null>(null)
  const [evalResult, setEvalResult] = useState<CommandDebugRunResult | null>(null)

  const loadEnv = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_ENV_ENDPOINT, {})
      if (!result.ok) {
        setError(result.error.message)
        return
      }
      setEnv(result.value as CommandEnvValue)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadEnv()
  }, [loadEnv])

  const runSandbox = useCallback(async (): Promise<void> => {
    if (script.trim().length === 0) return
    setEvalRunning(true)
    setEvalError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_DEBUG_ENDPOINT, { script })
      if (!result.ok) {
        setEvalError(result.error.message)
        return
      }
      setEvalResult((result.value as CommandDebugValue).primary)
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : String(err))
    } finally {
      setEvalRunning(false)
    }
  }, [script])

  return (
    <div className="tpc-envScroll">
      <div className="tpc-detailHead">
        <div className="tpc-who">
          <h5 className="tpc-name">{t('cmdEnvTitle')}</h5>
          <p className="tpc-path">{t('cmdEnvIntro')}</p>
        </div>
        <div className="tpc-headActions">
          <button type="button" className="tpc-btn" disabled={loading} onClick={() => { void loadEnv() }}>
            {loading ? t('cmdScanningShort') : t('cmdScanShort')}
          </button>
        </div>
      </div>

      <div className="tpc-detailScroll">
        <div className="tpc-term">
          <div className="tpc-termHead">
            <div className="tpc-termHeadMain">
              <span className="tpc-termDot" />
              <span className="tpc-termHeadLabel">{t('cmdSandboxTitle')}</span>
            </div>
            <span className="tpc-termMs">omp-shell</span>
          </div>
          <div className="tpc-termPrompt">
            <span className="tpc-termDollar" aria-hidden="true">$</span>
            <input
              className="tpc-termInput"
              value={script}
              spellCheck={false}
              placeholder={t('cmdSandboxPlaceholder')}
              onChange={event => setScript(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !evalRunning) {
                  event.preventDefault()
                  void runSandbox()
                }
              }}
            />
            <div className="tpc-termActions">
              <button
                type="button"
                className="tpc-termRunBtn"
                disabled={evalRunning}
                onClick={() => { void runSandbox() }}
              >
                <span>{evalRunning ? t('cmdDbgRunning') : t('cmdSandboxRun')}</span>
                {!evalRunning ? <span className="tpc-termEnter" aria-hidden="true">↵</span> : null}
              </button>
            </div>
          </div>
          {evalError !== null || evalResult !== null ? (
            <div className="tpc-termOut">
              {evalError !== null ? (
                <p className="tpc-toast" data-tone="error">{evalError}</p>
              ) : evalResult !== null ? (
                <OutputPane t={t} result={evalResult} />
              ) : null}
            </div>
          ) : null}
        </div>

        {error !== null ? <p className="tpc-toast" data-tone="error">{error}</p> : null}

        {env !== null ? (
          <div className="tpc-envGrid">
            <div className="tpc-impact">
              <span className="tpc-impactTitle">{fill(t('cmdEnvPathTitle'), { count: env.pathEntries.length })}</span>
              <ol className="tpc-envPathList">
                {env.pathEntries.map((dir, index) => (
                  <li key={`${index}-${dir}`}><code>{dir}</code></li>
                ))}
              </ol>
            </div>

            <div className="tpc-envSide">
              <div className="tpc-impact">
                <span className="tpc-impactTitle">{t('cmdEnvInitTitle')}</span>
                <span className="tpc-note">{env.initScriptEnabled ? t('cmdEnvInitOn') : t('cmdEnvInitOff')}</span>
                {env.initScriptPath !== undefined ? <code className="tpc-resCode">{env.initScriptPath}</code> : null}
              </div>

              <div className="tpc-impact">
                <span className="tpc-impactTitle">{fill(t('cmdEnvOverridesTitle'), { count: env.overrides.length })}</span>
                {env.overrides.length === 0 ? (
                  <span className="tpc-note">{t('cmdEnvNoOverrides')}</span>
                ) : (
                  <div className="tpc-resList">
                    {env.overrides.map(ov => (
                      <div className="tpc-resRow" key={ov.name}>
                        <span className="tpc-badge">{ov.mode}</span>
                        <code className="tpc-resCode">{ov.name}{ov.path ? ` → ${ov.path}` : ''}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="tpc-impact">
                <span className="tpc-impactTitle">{t('cmdEnvDisableFlags')}</span>
                {env.disabledOmpFlags.length === 0 ? (
                  <span className="tpc-note">{t('cmdEnvNoDisableFlags')}</span>
                ) : (
                  <div className="tpc-resList">
                    {env.disabledOmpFlags.map(flag => (
                      <div className="tpc-resRow" key={flag.key}>
                        <code className="tpc-resCode">{flag.key}={flag.value}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : loading ? (
          <div className="tpc-skeleton">{t('cmdLoading')}</div>
        ) : null}
      </div>
    </div>
  )
}
