/**
 * What this plugin knows about DSH's own tools: which belong together, which
 * plugin brings them, and what to tell the user about them.
 *
 * This is advice, not the list. Which tools there are is read from the running
 * host (`src/host/official-tool-list.ts`); one that is missing here is shown
 * under its own name and description.
 * @module @xiaoso/dsh-tool-plus/config/official-tools
 */

import type { BashPlusLocaleKey } from '../client/locales.ts'

/** Tools that only make sense together and share one switch. */
export interface KnownOfficialTools {
  /** What the setting stores: the name of the tool, or of the group when there are several. */
  id: string
  /** The preset row that brings them. Some tools reach a session only later, so the row tells that they exist. */
  module: string
  tools: readonly string[]
  labelKey: BashPlusLocaleKey
  hintKey: BashPlusLocaleKey
}

/** In the order the page shows them: the ones worth switching off first. */
export const KNOWN_OFFICIAL_TOOLS: readonly KnownOfficialTools[] = [
  { id: 'schedules', module: '@deepseek-ai/dsh-tool-schedule', tools: ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'], labelKey: 'officialSchedules', hintKey: 'officialSchedulesHint' },
  { id: 'plugin_manager', module: '@deepseek-ai/dsh-plugin-manager/tools', tools: ['plugin_manager'], labelKey: 'officialPluginManager', hintKey: 'officialPluginManagerHint' },
  { id: 'web_search', module: '@deepseek-ai/dsh-tool-web', tools: ['web_search'], labelKey: 'officialWebSearch', hintKey: 'officialWebSearchHint' },
  { id: 'web_fetch', module: '@deepseek-ai/dsh-tool-web', tools: ['web_fetch'], labelKey: 'officialWebFetch', hintKey: 'officialWebFetchHint' },
  { id: 'subagents', module: '@deepseek-ai/dsh-tool-subagent', tools: ['subagent', 'subagent_fork', 'list_subagent_models', 'send_message', 'list_agents', 'wait_agent', 'interrupt_agent'], labelKey: 'officialSubagents', hintKey: 'officialSubagentsHint' },
  { id: 'goals', module: '@deepseek-ai/dsh-tool-goal', tools: ['create_goal', 'get_goal', 'update_goal'], labelKey: 'officialGoals', hintKey: 'officialGoalsHint' },
  { id: 'todo_write', module: '@deepseek-ai/dsh-tool-todo', tools: ['todo_write'], labelKey: 'officialTodo', hintKey: 'officialTodoHint' },
  { id: 'ask_user_question', module: '@deepseek-ai/dsh-tool-ask-user', tools: ['ask_user_question'], labelKey: 'officialAskUser', hintKey: 'officialAskUserHint' },
  { id: 'present', module: '@deepseek-ai/dsh-tool-present', tools: ['present'], labelKey: 'officialPresent', hintKey: 'officialPresentHint' },
  { id: 'documents', module: '@deepseek-ai/dsh-tool-document', tools: ['document_render', 'document_convert', 'document_recalculate'], labelKey: 'officialDocuments', hintKey: 'officialDocumentsHint' },
  { id: 'cordis_inspect', module: '@deepseek-ai/dsh-tool-cordis', tools: ['cordis_inspect'], labelKey: 'officialCordis', hintKey: 'officialCordisHint' },
  { id: 'jobs', module: '@deepseek-ai/dsh-tool-jobs', tools: ['job_list', 'job_output', 'job_kill'], labelKey: 'officialJobs', hintKey: 'officialJobsHint' },
  { id: 'skill', module: '@deepseek-ai/dsh-tool-skill', tools: ['skill'], labelKey: 'officialSkill', hintKey: 'officialSkillHint' },
  { id: 'exit_plan_mode', module: '@deepseek-ai/dsh-plan-mode', tools: ['exit_plan_mode'], labelKey: 'officialPlanMode', hintKey: 'officialPlanModeHint' },
]

/** The tools behind the stored ids; an id we do not know is the name of a tool. */
export function toolsBehind(ids: readonly string[]): string[] {
  return ids.flatMap(id => KNOWN_OFFICIAL_TOOLS.find(known => known.id === id)?.tools ?? [id])
}
