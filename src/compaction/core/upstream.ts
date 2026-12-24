/**
 * What compaction takes from oh-my-pi as it is: which tool results to shorten and
 * how, and which reads a newer read replaced. The rest of its compaction module
 * would bring its whole provider catalogue along, so those few functions are
 * ported in the files next to this one.
 *
 * Nothing under `compaction/core/` knows the host.
 * @module @xiaoso/dsh-tool-plus/compaction/core/upstream
 */

export { DEFAULT_PRUNE_CONFIG, pruneSupersededToolResults, readToolSupersedeKey, SUPERSEDED_NOTICE } from '@oh-my-pi/pi-agent-core/compaction/pruning'
export { applyShakeRegions, DEFAULT_SHAKE_CONFIG, planProgressiveShake, RESCUE_SHAKE_CONFIG, type ShakeConfig } from '@oh-my-pi/pi-agent-core/compaction/shake'
export { getReadToolPath, type ProtectedToolMatcher } from '@oh-my-pi/pi-agent-core/compaction/tool-protection'
export type { SessionMessageEntry } from '@oh-my-pi/pi-agent-core/compaction/entries'
export type { Tokenizer } from '@oh-my-pi/pi-agent-core/tokenizer'
export type { AgentMessage } from '@oh-my-pi/pi-agent-core/types'

import type { AgentMessage } from '@oh-my-pi/pi-agent-core/types'

export type AssistantMessage = Extract<AgentMessage, { role: 'assistant' }>
export type ToolResultMessage = Extract<AgentMessage, { role: 'toolResult' }>
