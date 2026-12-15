/**
 * Structured command probe view, interactive runner (args + stdin + A/B system
 * comparison), and live omp-shell environment inspector + pipeline sandbox.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import {
  COMMAND_DEBUG_ENDPOINT,
  COMMAND_ENV_ENDPOINT,
  TOOL_PLUS_RPC_CHANNEL,
  type CommandDebugRunResult,
  type CommandDebugValue,
  type CommandEntryValue,
  type CommandEnvValue,
  type CommandProbeValue,
} from '../tools/shared/browser-rpc-channel.ts'
import { createWebConnectionRpc } from './web-connection-rpc.ts'
import type { BashPlusLocaleKey } from './locales.ts'

type Translate = (key: BashPlusLocaleKey) => string

function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => (key in values ? String(values[key]) : whole))
}

function RunResultBox(props: {
  t: Translate
  title: string
  result: CommandDebugRunResult
  accent?: boolean
}): ReactNode {
  const { t, title, result, accent = false } = props
  const exitOk = result.exitCode === 0
  return (
    <div className="tpc-dbgBox" data-accent={accent ? 'true' : undefined}>
      <div className="tpc-dbgBoxHead">
        <span className="tpc-dbgBoxTitle">{title}</span>
        <span className="tpc-dbgMeta">
          <span className="tpc-badge" data-tone={exitOk ? 'ok' : 'err'}>
            {fill(t('cmdDbgExit'), { code: result.exitCode ?? '?' })}
          </span>
          <span className="tpc-badge">{result.durationMs} ms</span>
          {result.timedOut ? <span className="tpc-badge" data-tone="err">{t('cmdDbgTimeout')}</span> : null}
          {result.truncated ? <span className="tpc-badge" data-tone="warn">{t('cmdDbgTruncated')}</span> : null}
        </span>
      </div>
      <pre className="tpc-console">{result.output.length > 0 ? result.output : t('cmdDbgEmptyOut')}</pre>
    </div>
  )
}

/** Structured resolution chain + interactive args/stdin/A-B runner for one command. */
export function CommandDebugger(props: {
  t: Translate
  entry: CommandEntryValue
  probe: CommandProbeValue | null
  probeError: string | null
  probing: boolean
}): ReactNode {
  const { t, entry, probe, probeError, probing } = props
  const [args, setArgs] = useState('--version')
  const [stdinOpen, setStdinOpen] = useState(false)
  const [stdin, setStdin] = useState('')
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [debugResult, setDebugResult] = useState<CommandDebugValue | null>(null)

  useEffect(() => {
    setArgs('--version')
    setStdin('')
    setStdinOpen(false)
    setRunError(null)
    setDebugResult(null)
  }, [entry.name])

  const canCompare = entry.systemPath !== undefined && !(entry.origin === 'sys' && entry.active === 'path')

  const execute = useCallback(async (compareWithSystem: boolean): Promise<void> => {
    setRunning(true)
    setRunError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_DEBUG_ENDPOINT, {
        name: entry.name,
        args,
        ...(stdin.length > 0 ? { stdin } : {}),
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

  const outputsMatch = debugResult?.systemCompare !== undefined
    && debugResult.primary.output.replace(/\r\n/g, '\n').trim() === debugResult.systemCompare.output.replace(/\r\n/g, '\n').trim()
    && debugResult.primary.exitCode === debugResult.systemCompare.exitCode

  return (
    <div className="tpc-dbgWrap">
      {probeError !== null ? (
        <p className="tpc-toast" data-tone="error">{probeError}</p>
      ) : probe !== null ? (
        <div className="tpc-impact">
          <div className="tpc-dbgBoxHead">
            <span className="tpc-impactTitle">{t('cmdResChain')}</span>
            <span className="tpc-badge">{probe.durationMs} ms</span>
          </div>
          {probe.resolutions.length > 0 ? (
            <div className="tpc-resList">
              {probe.resolutions.map((step, index) => (
                <div className="tpc-resRow" key={index} data-active={step.active ? 'true' : undefined}>
                  <span className="tpc-badge" data-tone={step.active ? 'ok' : undefined}>
                    {step.active ? t('cmdResWinner') : t('cmdResShadowed')}
                  </span>
                  <code className="tpc-resCode">{step.detail}</code>
                </div>
              ))}
            </div>
          ) : null}
          {probe.resolved.length > 0 ? (
            <span className="tpc-impactRow">
              <i>{t('cmdResCommandV')}</i>
              <b>{probe.resolved}</b>
            </span>
          ) : null}
          {probe.versionLines.length > 0 ? (
            <div className="tpc-resVer">
              <span className="tpc-fieldLabel">
                {t('cmdResVersion')}
                {probe.versionExitCode !== null ? ` · ${fill(t('cmdDbgExit'), { code: probe.versionExitCode })}` : ''}
              </span>
              <pre className="tpc-console tpc-consoleCompact">{probe.versionLines.join('\n')}</pre>
            </div>
          ) : null}
        </div>
      ) : probing ? (
        <div className="tpc-impact"><span className="tpc-note">{t('cmdProbing')}</span></div>
      ) : null}

      <div className="tpc-dbgCard">
        <div className="tpc-dbgBoxHead">
          <span className="tpc-fieldLabel">{t('cmdDbgTitle')}</span>
          <button
            type="button"
            className="tpc-linkBtn"
            onClick={() => setStdinOpen(open => !open)}
          >
            {stdinOpen ? `▾ ${t('cmdDbgStdinToggle')}` : `▸ ${t('cmdDbgStdinToggle')}`}
          </button>
        </div>
        <div className="tpc-dbgBar">
          <span className="tpc-dbgCmdPrefix">{entry.name}</span>
          <input
            className="tpc-input tpc-dbgArgsInput"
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
          <button
            type="button"
            className="tpc-btn tpc-btnPrimary"
            disabled={running}
            onClick={() => { void execute(false) }}
          >
            {running ? t('cmdDbgRunning') : t('cmdDbgRun')}
          </button>
          {canCompare ? (
            <button
              type="button"
              className="tpc-btn"
              disabled={running}
              onClick={() => { void execute(true) }}
            >
              {t('cmdDbgCompare')}
            </button>
          ) : null}
        </div>
        {stdinOpen ? (
          <textarea
            className="tpc-textarea"
            rows={3}
            value={stdin}
            spellCheck={false}
            placeholder={t('cmdDbgStdinPlaceholder')}
            onChange={event => setStdin(event.target.value)}
          />
        ) : null}
        {runError !== null ? <p className="tpc-toast" data-tone="error">{runError}</p> : null}
        {debugResult !== null ? (
          debugResult.systemCompare !== undefined ? (
            <div className="tpc-dbgCompareWrap">
              <div className="tpc-dbgCompareBanner">
                <span className="tpc-badge" data-tone={outputsMatch ? 'ok' : 'warn'}>
                  {outputsMatch ? t('cmdDbgMatch') : t('cmdDbgDiff')}
                </span>
              </div>
              <div className="tpc-dbgCompareGrid">
                <RunResultBox
                  t={t}
                  title={fill(t('cmdDbgPrimary'), { name: entry.name })}
                  result={debugResult.primary}
                  accent
                />
                <RunResultBox
                  t={t}
                  title={fill(t('cmdDbgSystem'), { path: entry.systemPath ?? 'PATH' })}
                  result={debugResult.systemCompare}
                />
              </div>
            </div>
          ) : (
            <RunResultBox t={t} title={entry.name} result={debugResult.primary} />
          )
        ) : probe === null && probeError === null && !probing ? (
          <pre className="tpc-console tpc-consoleCompact">{t('cmdProbeEmpty')}</pre>
        ) : null}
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
        <div className="tpc-dbgCard">
          <span className="tpc-fieldLabel">{t('cmdSandboxTitle')}</span>
          <div className="tpc-dbgBar">
            <input
              className="tpc-input tpc-dbgArgsInput"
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
            <button type="button" className="tpc-btn tpc-btnPrimary" disabled={evalRunning} onClick={() => { void runSandbox() }}>
              {evalRunning ? t('cmdDbgRunning') : t('cmdSandboxRun')}
            </button>
          </div>
          {evalError !== null ? <p className="tpc-toast" data-tone="error">{evalError}</p> : null}
          {evalResult !== null ? <RunResultBox t={t} title="omp-shell" result={evalResult} /> : null}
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
