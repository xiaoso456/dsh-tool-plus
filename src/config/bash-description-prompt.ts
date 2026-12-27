/**
 * What the model is told about the `description` argument of bash. The default
 * is the text of DSH's own bash; the user can replace it with a text of theirs,
 * and the settings page offers the same request in the language of the interface
 * as a starting point.
 *
 * Shared by the host and the browser: the settings page shows as the default
 * exactly what the tool registers.
 * @module @xiaoso/dsh-tool-plus/config
 */

/** The text used while the user has set none. */
export function defaultDescriptionPrompt(required: boolean): string {
  return `${required ? 'One-line' : 'Optional one-line'} description of what this command does in active voice, 5-10 words (shown in the UI). `
    + 'Examples: "ls" → "List files in current directory"; "git status" → "Show working tree status"; "npm install" → "Install package dependencies".'
}

/** The text the model gets: the user's own as it is, or the default when that is blank. */
export function descriptionPrompt(settings: { bashDescriptionPrompt: string; bashDescriptionRequired: boolean }): string {
  return settings.bashDescriptionPrompt.trim() || defaultDescriptionPrompt(settings.bashDescriptionRequired)
}

/** A language the interface can be in, as the host lists it. */
export interface InterfaceLanguage {
  readonly id: string
  /** Its name, written in the language itself. */
  readonly label: string
}

/** A text that asks for descriptions in one language, and what to call it. */
export interface LanguagePrompt {
  language: string
  text: string
}

/**
 * The default, translated. Asked in Chinese and told to keep to it, a model
 * writes Chinese far more often in an English conversation than when an English
 * text names the language (63% against 21% with deepseek-v4.1-flash).
 */
const TRANSLATED: Readonly<Record<string, LanguagePrompt>> = {
  zh: {
    language: '简体中文',
    text: '用一句话说明这条命令做什么，主动语态，5-15 个字（显示在界面上）。无论对话用什么语言，都必须用简体中文写。'
      + '例如："ls" → "列出当前目录的文件"；"git status" → "查看工作区状态"；"npm install" → "安装项目依赖"。',
  },
}

/**
 * The request for descriptions in `language`. None says "optional": the user
 * keeps this text, while the switch that decides about it can change; the model
 * sees from the schema which one holds.
 * @returns undefined for English, which is what the default already asks for.
 */
export function descriptionPromptIn({ id, label }: InterfaceLanguage): LanguagePrompt | undefined {
  if (/^en\b/i.test(id)) return undefined
  // No examples for a language without a translation: English ones would draw the model back to English.
  return TRANSLATED[id] ?? {
    language: label,
    text: `One-line description of what this command does in active voice, written in ${label}, 5-10 words (shown in the UI).`,
  }
}
