/*
 * The order of steps is ported from oh-my-pi
 * (packages/coding-agent/src/session/session-maintenance.ts) — MIT.
 *   Copyright (c) 2025 Mario Zechner
 *   Copyright (c) 2025-2026 Can Bölük
 */
/**
 * The compaction row of our presets.
 *
 * It is the official engine with other decisions: when to compact, what to keep
 * and who writes the checkpoint follow oh-my-pi. The official code keeps the
 * lock, the commit, the framing, the retry after an overflow and `/compact`.
 * While our compaction is off every method hands straight to it, so such a
 * session behaves as with the official row.
 * @module @xiaoso/dsh-tool-plus/compaction
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { toolPairingBalancedBefore, type CompactionResult, type CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import { BasicCompactionEngine, type BasicCompactionConfig, type ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import { SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import type { CompactionConfig } from '../../config/settings.ts'
import type { Limits } from '../core/limits.ts'
import { prepareCompaction, splitAt, type Preparation } from '../core/prepare.ts'
import { countMessages, countText } from '../core/tokens.ts'
import { DEFAULT_SHAKE_CONFIG, RESCUE_SHAKE_CONFIG } from '../core/upstream.ts'
import { BackgroundRuns, type BackgroundRun } from './background.ts'
import { limitsFor, presetSummaryModel } from './budget.ts'
import { writeCheckpoint, type CheckpointJob, type WritingMethodId } from './checkpoint-writer.ts'
import { seqOf, viewSession, type SessionView } from './session-view.ts'
import { activeCompaction } from './settings-service.ts'
import { dropSupersededReads, shakeSession } from './tool-results.ts'
import type { Checkpoint, Conversation, ModelRoute } from './types.ts'

/** How far back Anthropic looks for a cached prompt, in message blocks. */
const CLAUDE_CACHE_LOOKBACK = 20

/** Writes the checkpoint for a part the official code is about to replace. */
type Writer = (input: Conversation, signal: AbortSignal) => Promise<Checkpoint>

/** What one automatic pass works with. */
interface Pass {
  readonly trigger: CompactionTrigger
  readonly agent: Agent
  readonly session: Session
  readonly settings: CompactionConfig
  readonly limits: Limits
  readonly signal: AbortSignal
}

/** Where a pass would cut the conversation. */
interface Cut {
  readonly view: SessionView
  readonly preparation: Preparation
  readonly firstKept: SessionSeq
}

/** The checkpoint would not make the conversation shorter. */
class NothingGained extends Error {}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isWriting(method: string | undefined): method is WritingMethodId {
  return method === 'handoff' || method === 'soft'
}

/** The model that holds the conversation: the one that last answered, else the one chosen for the next request. */
function liveRoute({ session, options }: Agent): ModelRoute | undefined {
  for (const seq of [...session.surface.nodes].reverse()) {
    // oxlint-disable-next-line typescript/no-deprecated -- the official engine reads the log the same way; there is no successor yet.
    const event = session.eventAt(seq)
    if (event?.type !== 'assistant/message') continue
    const { provider, model } = event.data.message.source
    return { provider, model }
  }
  const { provider, model } = { ...options, ...session.requestHeader()?.config }
  return provider && model ? { provider, model } : undefined
}

/**
 * The official policy with the recent part kept as messages, as upstream does.
 * On its own the official engine replaces everything and quotes the recent part
 * inside the checkpoint.
 */
function keepingRecentMessages(config: ResolvedConfig): ResolvedConfig {
  return { ...config, retainTail: true, modelPolicies: config.modelPolicies.map(policy => ({ ...policy, retainTail: true })) }
}

function checkpointTokens({ summary }: Checkpoint): number {
  return countText(summary.map(block => block.type === 'text' ? block.text : '').join('\n'))
}

// Calls from outside reach the engine through a Cordis proxy, which cannot see
// `#private` fields. Plain `private` ones work.
export class ToolPlusCompaction extends BasicCompactionEngine {
  private readonly background = new BackgroundRuns()
  /** Who writes the checkpoint of the commit that is running. */
  private readonly writers = new WeakMap<Session, Writer>()
  /**
   * Sessions whose last pass could not free enough, with the cut it had then.
   * Another try is only worth it once the cut has moved.
   */
  private readonly stuck = new WeakMap<Session, SessionSeq | undefined>()
  private readonly warnedOfFixedPart = new WeakSet<Session>()

  constructor(ctx: Context, config: BasicCompactionConfig = {}) {
    super(ctx, config)
    const official = this.config
    const ours = keepingRecentMessages(official)
    // The official code reads its policy from here in every pass, and the
    // setting can change while the engine is mounted.
    Object.defineProperty(this, 'config', { get: () => activeCompaction(ctx) === undefined ? official : ours })
    ctx.effect(() => () => { this.background.stop() }, 'tool-plus: summaries in the background')
    if (!this.config.auto) return
    // Before the official listener, so a turn starts without outdated reads when
    // its size is checked.
    ctx.on('agent/pre-step', ({ agent, step }, next) => {
      if (step === 1 && activeCompaction(ctx)?.dropSupersededReads === true) {
        try {
          dropSupersededReads(ctx, agent.session, /claude/i.test(liveRoute(agent)?.model ?? '') ? CLAUDE_CACHE_LOOKBACK : undefined)
        } catch (error) {
          ctx.logger.warn(`compaction: outdated reads could not be dropped: ${messageOf(error)}`)
        }
      }
      return next()
    }, { prepend: true })
  }

  // -- What the official engine calls ----------------------------------------

  override async compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null> {
    const { session } = agent
    const settings = activeCompaction(this.ctx)
    const header = session.requestHeader()
    if (settings === undefined) this.background.drop(session)
    if (settings === undefined || !header?.config.provider || !header.config.model) return super.compactIfNeeded(agent, trigger, signal)
    const info = await this.ctx.llm.resolveModelInfo(header.config.provider, header.config.model, signal)
    const limits = limitsFor(this.config, header, info, settings)
    if (limits === undefined) return super.compactIfNeeded(agent, trigger, signal)
    const pass: Pass = { trigger, agent, session, settings, limits, signal }
    return trigger === 'pressure' ? this.relievePressure(pass) : this.recoverFromOverflow(pass)
  }

  /** `/compact` always writes a separate summary, whatever the automatic order says. */
  override async compactNow(...args: Parameters<BasicCompactionEngine['compactNow']>): Promise<CompactionResult | null> {
    const [agent] = args
    this.background.drop(agent.session)
    this.stuck.delete(agent.session)
    return this.withWriter(agent.session, this.regionWriter(agent, ['soft']), () => super.compactNow(...args))
  }

  protected override async summarize(input: Conversation, agent: Agent, signal: AbortSignal = new AbortController().signal): Promise<Checkpoint> {
    const settings = activeCompaction(this.ctx)
    if (settings === undefined) return super.summarize(input, agent, signal)
    // Without a writer the official code chose the part itself: the
    // conversation has to fit a smaller model before the switch to it.
    const write = this.writers.get(agent.session)
      ?? this.regionWriter(agent, [...new Set([...settings.methods.filter(isWriting), 'soft' as const])])
    return write(input, signal)
  }

  // -- Automatic compaction --------------------------------------------------

  private async relievePressure(pass: Pass): Promise<CompactionResult | null> {
    const { session, limits } = pass
    if (this.stuck.has(session)) {
      const cut = this.cut(pass)
      if (cut === undefined || cut.firstKept === this.stuck.get(session)) return null
      this.stuck.delete(session)
    }
    const contextTokens = this.contextTokens(session)
    if (contextTokens <= limits.thresholdTokens) {
      this.writeAhead(pass, contextTokens)
      return null
    }
    if (this.waitsForBackground(pass, contextTokens)) return null
    if (viewSession(session).fixedTokens > limits.recoveryTokens) {
      if (!this.warnedOfFixedPart.has(session)) this.ctx.logger.warn('compaction: the system prompt and the tools alone nearly fill the context, so compacting cannot help')
      this.warnedOfFixedPart.add(session)
      return null
    }
    return this.runMethods(pass, pass.settings.methods, contextTokens)
  }

  private async recoverFromOverflow(pass: Pass): Promise<CompactionResult | null> {
    this.stuck.delete(pass.session)
    // A handoff has to send the very conversation the model just refused.
    const methods = pass.settings.methods.filter(method => method !== 'handoff')
    if (methods.length === 0) {
      this.background.drop(pass.session)
      return super.compactIfNeeded(pass.agent, 'context-overflow', pass.signal)
    }
    return this.runMethods(pass, methods, this.contextTokens(pass.session))
  }

  /** Try the methods in their order until one makes enough room. */
  private async runMethods(pass: Pass, methods: CompactionConfig['methods'], contextTokens: number): Promise<CompactionResult | null> {
    const { trigger, session, limits, signal } = pass
    let ready = this.takeFromBackground(pass, contextTokens)
    let shaken = false
    let failure: { method: string; error: unknown } | undefined
    for (const method of methods) {
      if (failure !== undefined) this.ctx.logger.warn(`compaction: ${failure.method} failed, trying ${method}: ${messageOf(failure.error)}`)
      let result: CompactionResult
      try {
        if (ready !== undefined) {
          const { firstKept, checkpoint } = ready
          ready = undefined
          result = await this.replaceBefore(pass, firstKept, async () => checkpoint!)
        } else if (method === 'shake') {
          shaken = true
          const freed = await shakeSession(this.ctx, session, DEFAULT_SHAKE_CONFIG, signal)
          const enough = trigger === 'pressure'
            ? contextTokens - freed <= limits.recoveryTokens
            : freed > 0 && this.contextTokens(session) <= limits.thresholdTokens
          if (enough) return null
          failure = { method, error: new NothingGained(freed === 0 ? 'nothing to shorten' : `freed only ~${freed} tokens`) }
          continue
        } else {
          let cut = this.cut(pass)
          if (cut === undefined && !shaken) {
            // One huge recent turn. Shortening its results may let the cut move into it.
            shaken = true
            await shakeSession(this.ctx, session, RESCUE_SHAKE_CONFIG, signal)
            cut = this.cut(pass)
          }
          if (cut === undefined) return this.giveUp(pass)
          const { firstKept } = cut
          result = await this.replaceBefore(pass, firstKept, this.shorterCheckpoint(pass, cut, method))
        }
      } catch (error) {
        signal.throwIfAborted()
        failure = { method, error }
        continue
      }
      const roomFor = trigger === 'pressure' ? limits.recoveryTokens : limits.promptTokens
      const fits = (): boolean => viewSession(session).storedTokens <= roomFor
      if (!fits() && !shaken) await shakeSession(this.ctx, session, RESCUE_SHAKE_CONFIG, signal)
      if (!fits()) this.giveUp(pass)
      return result
    }
    if (failure?.error instanceof NothingGained) return this.giveUp(pass)
    throw failure!.error
  }

  private giveUp(pass: Pass): null {
    this.ctx.logger.warn('compaction: too little could be freed; the most recent turn alone is too large')
    if (pass.trigger === 'pressure') this.stuck.set(pass.session, this.cut(pass)?.firstKept)
    return null
  }

  /** Context size: what the provider billed, never less than our own count of what is stored. */
  private contextTokens(session: Session): number {
    return Math.max(this.ctx.tokenMeter.measure(session, session.requestHeader()).totalTokens, viewSession(session).storedTokens)
  }

  private cut({ session, limits }: Pass): Cut | undefined {
    const view = viewSession(session)
    const preparation = prepareCompaction(view.messages, view.previousSummary, {
      keepTokens: limits.keepTokens,
      billedPromptTokens: view.billedPromptTokens,
      canCutBefore: index => toolPairingBalancedBefore(session, seqOf(view.entries[index]!)),
    })
    return preparation === undefined ? undefined : { view, preparation, firstKept: seqOf(view.entries[preparation.firstKept]!) }
  }

  /** Put a checkpoint in the place of everything before `firstKept`. */
  private async replaceBefore({ agent, session, signal }: Pass, firstKept: SessionSeq, write: Writer): Promise<CompactionResult> {
    const { nodes } = session.surface
    return this.withWriter(session, write, () => super.compactRegion(viewSession(session).start!, nodes[nodes.indexOf(firstKept) - 1]!, agent, signal))
  }

  private async withWriter<T>(session: Session, write: Writer, run: () => Promise<T>): Promise<T> {
    this.writers.set(session, write)
    try {
      return await run()
    } finally {
      this.writers.delete(session)
    }
  }

  // -- Writing ---------------------------------------------------------------

  private jobFor(agent: Agent, settings: CompactionConfig, { view, preparation, firstKept }: Cut): CheckpointJob {
    const live = liveRoute(agent)
    if (live === undefined) throw new Error('no model has answered in this session and none is chosen')
    const models = [settings.soft.model, presetSummaryModel(this.config, live), live].filter(route => route !== undefined)
    return {
      ctx: this.ctx, session: agent.session, settings, live, preparation, firstKept,
      summaryModels: models.filter((route, index) => models.findIndex(other => other.provider === route.provider && other.model === route.model) === index),
      conversation: agent.session.deriveMessages(),
      promptTokens: view.storedTokens,
    }
  }

  /** A checkpoint for the part before the cut that is shorter than that part. */
  private shorterCheckpoint({ agent, settings, signal }: Pass, cut: Cut, method: WritingMethodId): Writer {
    const job = this.jobFor(agent, settings, cut)
    const { view, preparation } = cut
    const replaced = countText(view.previousSummary ?? '') + countMessages(preparation.history) + countMessages(preparation.turnPrefix)
    return async () => {
      const checkpoint = await writeCheckpoint(method, job, signal)
      if (checkpointTokens(checkpoint) >= replaced) throw new NothingGained('the summary is not shorter than what it replaces')
      return checkpoint
    }
  }

  /** A checkpoint for a part the official code chose: the first messages of `input`, all of them conversation. */
  private regionWriter(agent: Agent, methods: readonly WritingMethodId[]): Writer {
    return async (input, signal) => {
      const settings = activeCompaction(this.ctx)
      if (settings === undefined) return super.summarize(input, agent, signal)
      const view = viewSession(agent.session)
      const count = input.messages.filter(({ role }, index) => index > 0 || role !== 'system').length - (view.previousSummary === undefined ? 0 : 1)
      const preparation = splitAt(view.messages, count, view.previousSummary)
      const next = view.entries[count]
      const job: CheckpointJob = {
        ...this.jobFor(agent, settings, { view, preparation, firstKept: next === undefined ? SessionSeq(agent.session.seq) : seqOf(next) }),
        conversation: [...input.messages],
      }
      let failure: unknown
      for (const method of methods) {
        try {
          return await writeCheckpoint(method, job, signal)
        } catch (error) {
          signal.throwIfAborted()
          failure = error
          if (method !== methods.at(-1)) this.ctx.logger.warn(`compaction: ${method} failed, trying the next method: ${messageOf(error)}`)
        }
      }
      throw failure
    }
  }

  // -- In the background -----------------------------------------------------

  /** Only the first method runs in the background, and only when a model writes it. */
  private backgroundMethod({ settings }: Pass): WritingMethodId | undefined {
    const [first] = settings.methods
    return settings.writeAhead && isWriting(first) ? first : undefined
  }

  /** Close to the threshold: have the next checkpoint written while the conversation goes on. */
  private writeAhead(pass: Pass, contextTokens: number): void {
    const { session, limits } = pass
    const method = this.backgroundMethod(pass)
    if (method === undefined) { this.background.drop(session); return }
    if (contextTokens < limits.backgroundTokens) return
    const run = this.background.get(session)
    if (run !== undefined) {
      if (run.checkpoint === undefined) return
      if (contextTokens - run.contextTokens <= limits.refreshTokens && this.stillFits(pass, run, contextTokens)) return
    }
    this.startInBackground(pass, method, contextTokens)
  }

  /** Past the threshold: whether to go on for now because a checkpoint is being written. */
  private waitsForBackground(pass: Pass, contextTokens: number): boolean {
    const method = this.backgroundMethod(pass)
    if (method === undefined || contextTokens >= pass.limits.graceTokens) return false
    const run = this.background.get(pass.session)
    if (run === undefined) this.startInBackground(pass, method, contextTokens)
    return run?.checkpoint === undefined
  }

  private startInBackground(pass: Pass, method: WritingMethodId, contextTokens: number): void {
    const { agent, session, settings } = pass
    this.background.drop(session)
    const cut = this.cut(pass)
    if (cut === undefined) return
    const job = this.jobFor(agent, settings, cut)
    this.background.start(
      session,
      { firstKept: cut.firstKept, contextTokens },
      abort => writeCheckpoint(method, job, abort),
      (error) => { this.ctx.logger.warn(`compaction: the summary in the background failed: ${messageOf(error)}`) },
    )
  }

  /** The session's finished checkpoint, when it is still of use. One that is not finished is stopped. */
  private takeFromBackground(pass: Pass, contextTokens: number): BackgroundRun | undefined {
    const run = this.background.get(pass.session)
    this.background.drop(pass.session)
    return run?.checkpoint !== undefined && pass.settings.writeAhead && this.stillFits(pass, run, contextTokens) ? run : undefined
  }

  /** Whether a finished checkpoint still covers the start of the conversation and makes enough room. */
  private stillFits({ session, limits }: Pass, run: BackgroundRun, contextTokens: number): boolean {
    const view = viewSession(session)
    const kept = view.entries.findIndex(entry => seqOf(entry) === run.firstKept)
    // A summary that was put in since then starts the conversation; this one does not cover it.
    if (kept <= 0 || view.start === undefined || view.start >= run.revision) return false
    const projected = view.fixedTokens + checkpointTokens(run.checkpoint!) + countMessages(view.messages.slice(kept))
    if (projected >= view.storedTokens) return false
    return session.seq === run.revision || (projected <= limits.recoveryTokens && projected < contextTokens)
  }
}

export default ToolPlusCompaction
