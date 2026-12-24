/**
 * The sizes for one model: this host's window and answer reserve, the preset's
 * policy and the user's settings, put into upstream's rules.
 * @module @xiaoso/dsh-tool-plus/compaction/dsh/budget
 */

import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { EpochHeader } from '@deepseek-ai/dsh-session'
import type { CompactionConfig } from '../../config/settings.ts'
import { fixedThreshold, percentThreshold, resolveLimits, type Limits } from '../core/limits.ts'
import type { ModelRoute } from './types.ts'

function policyFor(config: ResolvedConfig, route: { readonly provider: string; readonly model: string }) {
  return config.modelPolicies.find(policy => policy.provider === route.provider && policy.model === route.model)
}

/** The summary model the preset itself names for this model, if any. */
export function presetSummaryModel(config: ResolvedConfig, route: ModelRoute): ModelRoute | undefined {
  const own = policyFor(config, route)
  const provider = own?.summarizationProvider ?? config.summarizationProvider
  return provider === '' ? undefined : { provider, model: own?.summarizationModel ?? config.summarizationModel }
}

/** Undefined when the model's window is unknown or leaves no room; the official engine explains that to the user. */
export function limitsFor(config: ResolvedConfig, header: EpochHeader, info: LlmResolvedModelInfo, settings: CompactionConfig): Limits | undefined {
  const contextWindow = info.context?.contextWindow
  if (contextWindow === undefined) return undefined
  const answerTokens = header.config.maxTokens ?? info.defaultMaxTokens ?? 0
  // This host asks for the same answer length every time, where upstream shortens
  // it near the end of the window. A longer prompt than this would be refused.
  const longestPrompt = contextWindow - answerTokens
  const wanted = (): number => {
    if (settings.trigger?.unit === 'tokens') return fixedThreshold(contextWindow, settings.trigger.value)
    if (settings.trigger?.unit === 'percent') return percentThreshold(contextWindow, settings.trigger.value)
    const own = policyFor(config, header.config)
    return Math.floor(Math.min(contextWindow * (own?.thresholdRatio ?? config.thresholdRatio), longestPrompt - (own?.headroomTokens ?? config.headroomTokens)))
  }
  const thresholdTokens = Math.min(wanted(), longestPrompt)
  if (thresholdTokens <= 0) return undefined
  return resolveLimits({ contextWindow, thresholdTokens, answerTokens, keepTokens: settings.keepTokens, leadTokens: settings.writeAheadTokens })
}
