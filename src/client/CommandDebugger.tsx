/**
 * Trial runs of one command (which file answers, a prompt, examples, stdin, and
 * a comparison with the system's version), and the omp-shell environment page.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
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
import { ControlButton } from './controls.tsx'
import { fill, type BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

interface DebugPreset {
  label: string
  args: string
  stdin?: string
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
    <>
      <div className="tpc-termMeta">
        <Tag tone={exitOk ? 'success' : 'danger'}>{fill(t('cmdDbgExit'), { code: result.exitCode ?? '?' })}</Tag>
        <span className="tp-hint">{result.durationMs} ms</span>
        {result.timedOut ? <Tag tone="danger">{t('cmdDbgTimeout')}</Tag> : null}
        {result.truncated ? <Tag tone="warning">{t('cmdDbgTruncated')}</Tag> : null}
        <button type="button" className="tpc-termLink" onClick={handleCopy}>{t(copied ? 'cmdDbgCopied' : 'cmdDbgCopy')}</button>
      </div>
      <pre className="tpc-termPre tp-code">{result.output.length > 0 ? result.output : t('cmdDbgEmptyOut')}</pre>
    </>
  )
}

/** One side of the comparison with the system's command. */
function ComparePane(props: { t: Translate; title: string; result: CommandDebugRunResult }): ReactNode {
  const { t, title, result } = props
  return (
    <div>
      <div className="tpc-termTitle">
        <code className="tp-code">{title}</code>
        <span className="tp-hint">{fill(t('cmdDbgExit'), { code: result.exitCode ?? '?' })} · {result.durationMs} ms</span>
      </div>
      <pre className="tpc-termPre tp-code">{result.output.length > 0 ? result.output : t('cmdDbgEmptyOut')}</pre>
    </div>
  )
}

/** Runs one command in an isolated shell and shows what answered. */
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

  const canCompare = entry.systemPath !== undefined && entry.active !== 'system' && entry.active !== 'path'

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
  /** Which file answers, once that is known; the detail above already names the source. */
  const target = activeStep?.detail ?? entry.customPath ?? (entry.origin === 'sys' || entry.active === 'system' ? entry.systemPath : undefined)

  const outputsMatch = debugResult?.systemCompare !== undefined
    && debugResult.primary.output.replace(/\r\n/g, '\n').trim() === debugResult.systemCompare.output.replace(/\r\n/g, '\n').trim()
    && debugResult.primary.exitCode === debugResult.systemCompare.exitCode

  return (
    <div className="tpc-term">
      <div className="tpc-termBar">
        <span className="tpc-termTitle">
          {/* The open chain already names the file, so the bar does not repeat it. */}
          {target === undefined || chainOpen ? t('cmdProbe') : <><span className="tp-dot" data-tone="ok" />{t('cmdDbgActiveLabel')}<code className="tp-code">{target}</code></>}
        </span>
        {shadowedCount > 0 ? <Tag tone="neutral">{fill(t('cmdDbgShadowCount'), { count: shadowedCount })}</Tag> : null}
        <button type="button" className="tpc-termLink" aria-expanded={chainOpen} onClick={toggleChain}>{t(chainOpen ? 'cmdDbgChainHide' : 'cmdDbgChainToggle')}</button>
      </div>

      {/* What `type -a` finds for this name, first match first. */}
      {chainOpen ? (
        <div className="tpc-termChain">
          {probeError !== null ? (
            <p className="tp-hint tp-problem" role="alert">{probeError}</p>
          ) : probe === null ? (
            <span className="tp-hint">{probing ? t('cmdProbing') : activeSummary}</span>
          ) : (
            <>
              {probe.resolutions.map((step, index) => (
                <div className="tpc-termChainRow" key={index}>
                  <Tag tone={step.active ? 'success' : 'neutral'}>{t(step.active ? 'cmdResWinner' : 'cmdResShadowed')}</Tag>
                  <code className="tp-code">{step.detail}</code>
                </div>
              ))}
              {probe.resolved.length > 0
                ? <span className="tp-hint">{t('cmdResCommandV')} <code className="tp-code">{probe.resolved}</code> · {probe.durationMs} ms</span>
                : null}
            </>
          )}
        </div>
      ) : null}

      <div className="tpc-termPrompt">
        <span className="tpc-termSign tp-code">$<b>{entry.name}</b></span>
        <input
          className="tpc-termInput tp-code"
          value={args}
          spellCheck={false}
          aria-label={t('cmdDbgArgsPlaceholder')}
          placeholder={t('cmdDbgArgsPlaceholder')}
          onChange={event => setArgs(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !running) {
              event.preventDefault()
              void execute(false)
            }
          }}
        />
        {canCompare ? <ControlButton disabled={running} onClick={() => { void execute(true) }}>{t('cmdDbgCompare')}</ControlButton> : null}
        <ControlButton disabled={running} onClick={() => { void execute(false) }}>{t(running ? 'cmdDbgRunning' : 'cmdDbgRun')}</ControlButton>
      </div>

      <div className="tpc-termBar">
        <span className="tp-hint">{t('cmdDbgPresets')}</span>
        {presets.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className="tpc-chip tp-code"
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
        <span className="tpc-termTitle">
          {!stdinOpen && stdin.length > 0 ? <span className="tp-dot" data-tone="info" /> : null}
          {stdinOpen && stdin.length > 0 ? <button type="button" className="tpc-termLink" onClick={() => setStdin('')}>{t('cmdDbgStdinClear')}</button> : null}
          <button type="button" className="tpc-termLink" aria-expanded={stdinOpen} onClick={() => setStdinOpen(open => !open)}>{t(stdinOpen ? 'cmdDbgStdinHide' : 'cmdDbgStdinShow')}</button>
        </span>
      </div>

      {stdinOpen ? (
        <div className="tpc-termStdin">
          <textarea
            className="tp-code"
            rows={3}
            value={stdin}
            spellCheck={false}
            aria-label="stdin"
            placeholder={t('cmdDbgStdinPlaceholder')}
            onChange={event => setStdin(event.target.value)}
          />
        </div>
      ) : null}

      <div className="tpc-termOut">
        {runError !== null ? <p className="tp-hint tp-problem" role="alert">{runError}</p>
          : debugResult?.systemCompare !== undefined ? (
            <>
              <div className="tpc-termMeta"><Tag tone={outputsMatch ? 'success' : 'warning'}>{t(outputsMatch ? 'cmdDbgMatch' : 'cmdDbgDiff')}</Tag></div>
              <div className="tpc-compare">
                <ComparePane t={t} title={fill(t('cmdDbgPrimary'), { name: entry.name })} result={debugResult.primary} />
                <ComparePane t={t} title={fill(t('cmdDbgSystem'), { path: entry.systemPath ?? 'PATH' })} result={debugResult.systemCompare} />
              </div>
            </>
          )
            : debugResult !== null ? <OutputPane t={t} result={debugResult.primary} />
              : probe !== null && probe.versionLines.length > 0 ? (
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
              )
                : <span className="tp-hint">{t('cmdDbgIdleHint')}</span>}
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
    <div className="tpc-body">
      <div className="tpc-detailHead">
        <div className="tpc-who">
          <h3 className="tpc-name">{t('cmdEnvTitle')}</h3>
          <p className="tp-hint">{t('cmdEnvIntro')}</p>
        </div>
        <ControlButton disabled={loading} onClick={() => { void loadEnv() }}>{t(loading ? 'cmdScanningShort' : 'cmdScanShort')}</ControlButton>
      </div>

      <div className="tpc-term">
        <div className="tpc-termBar">
          <span className="tpc-termTitle">{t('cmdSandboxTitle')}</span>
        </div>
        <div className="tpc-termPrompt">
          <span className="tpc-termSign tp-code" aria-hidden="true">$</span>
          <input
            className="tpc-termInput tp-code"
            value={script}
            spellCheck={false}
            aria-label={t('cmdSandboxTitle')}
            placeholder={t('cmdSandboxPlaceholder')}
            onChange={event => setScript(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !evalRunning) {
                event.preventDefault()
                void runSandbox()
              }
            }}
          />
          <ControlButton disabled={evalRunning} onClick={() => { void runSandbox() }}>{t(evalRunning ? 'cmdDbgRunning' : 'cmdSandboxRun')}</ControlButton>
        </div>
        {evalError === null && evalResult === null ? null : (
          <div className="tpc-termOut">
            {evalError !== null ? <p className="tp-hint tp-problem" role="alert">{evalError}</p>
              : evalResult !== null ? <OutputPane t={t} result={evalResult} />
                : null}
          </div>
        )}
      </div>

      {error === null ? null : <p className="tp-hint tp-problem" role="alert">{error}</p>}
      {env === null
        ? loading ? <p className="tp-hint">{t('cmdLoading')}</p> : null
        : (
          <div className="tpc-env">
            <section className="tpc-section">
              <h4>{fill(t('cmdEnvPathTitle'), { count: env.pathEntries.length })}</h4>
              <ol className="tp-code">
                {env.pathEntries.map((dir, index) => <li key={`${index}-${dir}`}>{dir}</li>)}
              </ol>
            </section>
            <div>
              <section className="tpc-section">
                <h4>{t('cmdEnvInitTitle')}</h4>
                <p className="tp-hint">{t(env.initScriptEnabled ? 'cmdEnvInitOn' : 'cmdEnvInitOff')}</p>
                {env.initScriptPath === undefined ? null : <p className="tp-hint"><code className="tp-code">{env.initScriptPath}</code></p>}
              </section>
              <section className="tpc-section">
                <h4>{fill(t('cmdEnvOverridesTitle'), { count: env.overrides.length })}</h4>
                {env.overrides.length === 0 ? <p className="tp-hint">{t('cmdEnvNoOverrides')}</p> : null}
                {env.overrides.map(({ name, mode, path }) => (
                  <p className="tp-hint tpc-overrides" key={name}>
                    <Tag tone="neutral">{mode}</Tag>
                    <code className="tp-code">{name}{path === undefined ? '' : ` → ${path}`}</code>
                  </p>
                ))}
              </section>
              <section className="tpc-section">
                <h4>{t('cmdEnvDisableFlags')}</h4>
                {env.disabledOmpFlags.length === 0 ? <p className="tp-hint">{t('cmdEnvNoDisableFlags')}</p> : null}
                {env.disabledOmpFlags.map(({ key, value }) => <p className="tp-hint" key={key}><code className="tp-code">{key}={value}</code></p>)}
              </section>
            </div>
          </div>
        )}
    </div>
  )
}
