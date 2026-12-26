/**
 * 模型没处理完 `ast_edit` 的预览之前，不让它接着干别的，也不让这一轮结束。
 *
 * 移植自上游代理循环的 soft tool requirement（`packages/agent/src/agent-loop.ts`）：预览出现后提醒
 * 一次；模型改调别的工具则不执行，直接收尾则再提醒；连续三步不处理就放弃。DSH 的插件不能强制模型
 * 调用某个工具，所以放弃时由这里代为丢弃——上游强制的也是丢弃，文件都不会被改动。
 * @module @xiaoso/dsh-tool-plus/bridge
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import {
  APPLY_TOOL_NAME, DISCARD_TOOL_NAME, peekPendingAction, PENDING_ACTION_NOTICE, resolvePendingAction, type PendingAction,
} from '../omp/tools/resolve.ts'
import resolveReminderMd from '../omp/prompts/system/resolve-reminder.md' with { type: 'text' }
import { renderOmpPrompt } from '../shared/omp-prompt.ts'
import { conversationStateOf } from './session.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'tool-plus': { kind: 'tool-plus', form: 'notice', summary: string }
  }
}

/** 上游的 `MAX_SOFT_TOOL_ESCALATIONS`。 */
const MAX_IGNORED_STEPS = 3

/** `run_code` 自己不拦：PTC 里只能从程序中确认或放弃，程序里的每个调用会各自走到这里。 */
const NOT_GATED: readonly string[] = [APPLY_TOOL_NAME, DISCARD_TOOL_NAME, RUN_CODE_NAME]

/** 已经提醒过、还在等模型处理的那个预览。 */
interface Requirement {
  id: string
  ignoredSteps: number
  ignoredThisStep: boolean
}

export function installPendingGate(ctx: Context): () => void {
  const requirements = new WeakMap<object, Requirement>()
  const ownerOf = (session: object) => ({ state: conversationStateOf(session) })

  const unsettled = (session: object): Requirement | undefined => {
    const requirement = requirements.get(session)
    return requirement?.id === peekPendingAction(ownerOf(session))?.id ? requirement : undefined
  }

  /** 这一步开始前要告诉模型的话；没有则为 `undefined`。 */
  const noticeFor = async (session: object): Promise<UserMessage | undefined> => {
    const pending = peekPendingAction(ownerOf(session))
    if (pending === undefined) {
      requirements.delete(session)
      return undefined
    }
    const requirement = requirements.get(session)
    if (requirement?.id !== pending.id) {
      requirements.set(session, { id: pending.id, ignoredSteps: 0, ignoredThisStep: false })
      return reminder(pending)
    }
    if (requirement.ignoredThisStep) requirement.ignoredSteps++
    requirement.ignoredThisStep = false
    if (requirement.ignoredSteps < MAX_IGNORED_STEPS) return undefined
    const { content } = await resolvePendingAction(ownerOf(session), 'discard', 'left pending for too long; no files were changed.')
    const text = content.map(block => block.type === 'text' ? block.text : '').join('')
    return notice(`<system-reminder>\n${text}\n</system-reminder>`, pending.label)
  }

  const disposers = [
    ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted) return decision
      const message = await noticeFor(agent.session)
      return message === undefined ? decision : { ...decision, messages: [...decision.messages, message] }
    }, { prepend: true }),

    ctx.on('tools/pre-execute', async (exec, next) => {
      const requirement = exec.agent === undefined ? undefined : unsettled(exec.agent.session)
      if (requirement === undefined || NOT_GATED.includes(exec.name)) return next()
      requirement.ignoredThisStep = true
      return { kind: 'deny', reason: PENDING_ACTION_NOTICE }
    }, { prepend: true }),

    ctx.on('agent/turn-stopping', ({ agent, signal }) => {
      const requirement = unsettled(agent.session)
      const pending = peekPendingAction(ownerOf(agent.session))
      if (requirement === undefined || pending === undefined || signal.aborted) return
      requirement.ignoredThisStep = true
      agent.steer(reminder(pending))
    }),
  ]
  return () => { for (const dispose of disposers) dispose() }
}

function reminder({ sourceToolName, label }: PendingAction): UserMessage {
  return notice(renderOmpPrompt(resolveReminderMd, {
    vars: { toolName: sourceToolName },
    adapt: [
      ['call `resolve` with', `call \`${APPLY_TOOL_NAME}\` with`],
      ['or `reject` with', `or \`${DISCARD_TOOL_NAME}\` with`],
    ],
  }), label)
}

function notice(text: string, summary: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'tool-plus', form: 'notice', summary } })
}
