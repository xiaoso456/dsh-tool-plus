/**
 * Trial runs of one command (a prompt, examples, stdin, and a comparison with
 * the system's version), and the omp-shell environment page.
 * @module @xiaoso/dsh-tool-plus/client
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode, type Ref } from 'react'
import { IconCopyOutlineRegular, IconPlusOutlineRegular, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { TOOL_PLUS_RPC_CHANNEL } from '../rpc/channel.ts'
import {
  COMMAND_DEBUG_ENDPOINT,
  COMMAND_ENV_ENDPOINT,
  type CommandDebugRunResult,
  type CommandDebugValue,
  type CommandEntryValue,
  type CommandEnvValue,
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

/** The line a command is typed on: what runs, its arguments, and the buttons that run it. */
function Prompt(props: {
  /** Fixed command in front of what is typed; without it the whole line is typed. */
  command?: string
  value: string
  label: string
  placeholder: string
  running: boolean
  inputRef?: Ref<HTMLInputElement>
  onChange: (value: string) => void
  onRun: () => void
  children: ReactNode
}): ReactNode {
  return (
    <div className="tpc-prompt">
      <span className="tpc-sign tp-code">${props.command === undefined ? null : <b>{props.command}</b>}</span>
      <input
        ref={props.inputRef}
        className="tp-code"
        value={props.value}
        spellCheck={false}
        aria-label={props.label}
        placeholder={props.placeholder}
        onChange={event => props.onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!props.running) props.onRun()
        }}
      />
      {props.children}
    </div>
  )
}

/** What one run printed and how it ended; `title` tells two of them apart. */
function OutputPane(props: { t: Translate; title?: string; result: CommandDebugRunResult }): ReactNode {
  const { t, title, result } = props
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setCopied(false)
  }, [result])

  const handleCopy = () => {
    copyText(result.output)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1400)
  }

  return (
    <div className="tpc-pane">
      <div className="tpc-paneHead">
        {title === undefined ? null : <span className="tp-hint">{title}</span>}
        <Tag tone={result.exitCode === 0 ? 'success' : 'danger'}>{fill(t('cmdDbgExit'), { code: result.exitCode ?? '?' })}</Tag>
        <span className="tp-hint">{result.durationMs} ms</span>
        {result.timedOut ? <Tag tone="danger">{t('cmdDbgTimeout')}</Tag> : null}
        {result.truncated ? <Tag tone="warning">{t('cmdDbgTruncated')}</Tag> : null}
        <button type="button" className="tpc-chip" data-plain="true" onClick={handleCopy}><IconCopyOutlineRegular size={14} />{t(copied ? 'cmdDbgCopied' : 'cmdDbgCopy')}</button>
      </div>
      <pre className="tp-code">{result.output.length > 0 ? result.output : t('cmdDbgEmptyOut')}</pre>
    </div>
  )
}

function sameOutcome(one: CommandDebugRunResult, other: CommandDebugRunResult): boolean {
  const text = (result: CommandDebugRunResult): string => result.output.replace(/\r\n/g, '\n').trim()
  return one.exitCode === other.exitCode && text(one) === text(other)
}

/** Runs one command in an isolated shell and shows what answered. */
export function CommandDebugger(props: {
  t: Translate
  entry: CommandEntryValue
  /** Who answers for the command now, in words. */
  activeName: string
  /** The argument line, so that the list can hand over the keyboard. */
  promptRef: Ref<HTMLInputElement>
}): ReactNode {
  const { t, entry, activeName, promptRef } = props
  const presets = useMemo(() => presetsFor(entry.name), [entry.name])
  const [args, setArgs] = useState('--version')
  const [stdinOpen, setStdinOpen] = useState(false)
  const [stdin, setStdin] = useState('')
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [debugResult, setDebugResult] = useState<CommandDebugValue | null>(null)

  const canCompare = entry.systemPath !== undefined && entry.active !== 'system' && entry.active !== 'path'

  const execute = useCallback(async (
    compareWithSystem: boolean,
    input: { args: string; stdin: string },
  ): Promise<void> => {
    setRunning(true)
    setRunError(null)
    try {
      const rpc = createWebConnectionRpc()
      const result = await rpc.call(TOOL_PLUS_RPC_CHANNEL, COMMAND_DEBUG_ENDPOINT, {
        name: entry.name,
        args: input.args,
        ...(input.stdin.length > 0 ? { stdin: input.stdin } : {}),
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
  }, [entry.name, entry.systemPath])

  const run = (compareWithSystem: boolean): void => { void execute(compareWithSystem, { args, stdin }) }

  const runPreset = (preset: DebugPreset): void => {
    const input = { args: preset.args, stdin: preset.stdin ?? '' }
    setArgs(input.args)
    setStdin(input.stdin)
    setStdinOpen(input.stdin.length > 0)
    void execute(false, input)
  }

  const same = debugResult?.systemCompare === undefined ? null : sameOutcome(debugResult.primary, debugResult.systemCompare)

  return (
    <section className="tpc-section" data-fill="true">
      <div className="tpc-sectionHead">
        <h4>{t('cmdTry')}</h4>
        {presets.map(preset => (
          <button key={preset.label} type="button" className="tpc-chip tp-code" disabled={running} onClick={() => runPreset(preset)}>{preset.label}</button>
        ))}
        <span className="tpc-end">
          {!stdinOpen && stdin.length > 0 ? <span className="tp-dot" data-tone="info" /> : null}
          {stdinOpen && stdin.length > 0 ? <button type="button" className="tpc-chip" data-plain="true" onClick={() => setStdin('')}>{t('cmdDbgStdinClear')}</button> : null}
          <button type="button" className="tpc-chip" data-plain="true" aria-expanded={stdinOpen} onClick={() => setStdinOpen(open => !open)}>
            {stdinOpen ? null : <IconPlusOutlineRegular size={14} />}{t(stdinOpen ? 'cmdDbgStdinHide' : 'cmdDbgStdinShow')}
          </button>
        </span>
      </div>

      <div className="tpc-term">
        <Prompt
          command={entry.name}
          value={args}
          label={t('cmdDbgArgsPlaceholder')}
          placeholder={t('cmdDbgArgsPlaceholder')}
          running={running}
          inputRef={promptRef}
          onChange={setArgs}
          onRun={() => run(false)}
        >
          {canCompare ? <ControlButton disabled={running} onClick={() => run(true)}>{t('cmdDbgCompare')}</ControlButton> : null}
          <ControlButton disabled={running} onClick={() => run(false)}>{t(running ? 'cmdDbgRunning' : 'cmdDbgRun')}</ControlButton>
        </Prompt>
        {stdinOpen ? (
          <textarea
            className="tpc-stdin tp-code"
            value={stdin}
            spellCheck={false}
            aria-label="stdin"
            placeholder={t('cmdDbgStdinPlaceholder')}
            onChange={event => setStdin(event.target.value)}
          />
        ) : null}
        <div className="tpc-out">
          {runError !== null ? <p className="tp-hint tp-problem" role="alert">{runError}</p>
            : debugResult === null ? <p className="tp-hint">{t('cmdDbgIdleHint')}</p>
              : (
                <>
                  {same === null ? null : <div className="tpc-verdict"><Tag tone={same ? 'success' : 'warning'}>{t(same ? 'cmdDbgMatch' : 'cmdDbgDiff')}</Tag></div>}
                  <div className="tpc-panes">
                    <OutputPane t={t} title={same === null ? undefined : activeName} result={debugResult.primary} />
                    {debugResult.systemCompare === undefined ? null : <OutputPane t={t} title={t('cmdModeSystem')} result={debugResult.systemCompare} />}
                  </div>
                </>
              )}
        </div>
      </div>
    </section>
  )
}

/**
 * Live omp-shell environment view + arbitrary pipeline eval sandbox.
 * @param props.actions - what the dialog itself offers at the top right.
 */
export function ShellEnvView(props: { t: Translate; actions: ReactNode }): ReactNode {
  const { t, actions } = props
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
    <>
      <div className="tpc-top tpc-envTop">
        <div className="tpc-who">
          <h3 className="tpc-name">{t('cmdEnvTitle')}</h3>
          <span className="tp-hint">{t('cmdEnvIntro')}</span>
        </div>
        <ControlButton disabled={loading} onClick={() => { void loadEnv() }}>{t(loading ? 'cmdScanningShort' : 'cmdScanShort')}</ControlButton>
        {actions}
      </div>
      <div className="tpc-body">
        <section className="tpc-section">
          <div className="tpc-sectionHead"><h4>{t('cmdSandboxTitle')}</h4></div>
          <div className="tpc-term">
            <Prompt
              value={script}
              label={t('cmdSandboxTitle')}
              placeholder={t('cmdSandboxPlaceholder')}
              running={evalRunning}
              onChange={setScript}
              onRun={() => { void runSandbox() }}
            >
              <ControlButton disabled={evalRunning} onClick={() => { void runSandbox() }}>{t(evalRunning ? 'cmdDbgRunning' : 'cmdSandboxRun')}</ControlButton>
            </Prompt>
            {evalError === null && evalResult === null ? null : (
              <div className="tpc-out">
                {evalError !== null ? <p className="tp-hint tp-problem" role="alert">{evalError}</p>
                  : evalResult !== null ? <OutputPane t={t} result={evalResult} />
                    : null}
              </div>
            )}
          </div>
        </section>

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
    </>
  )
}
