/**
 * 认出"这份预设是我们写的，之后没人改过"。
 *
 * 为什么需要它：profile 里的覆盖是整份配置，写进去就和原预设脱钩。原预设升级后，光看内容
 * 分不清不同之处是**用户改的**还是**升级带来的**，而两者的处理相反：前者要保留、覆盖前要问；
 * 后者应该直接换新，关掉开关时也该回到新的原样，而不是留下一份旧副本。
 *
 * 做法：从没被改过的原预设写出去时，末尾带一行指纹。内容还对得上指纹，就是没人动过。
 * 这一行是 disabled 的，不会挂载；它跟着配置走，不需要另外的状态文件。
 * @module @xiaoso/dsh-tool-plus/presets/stamp
 */

import { createHash } from 'node:crypto'
import { DOC_ROW } from './rebase.ts'
import { canonicalJson, isRowList, type PresetRow } from './rows.ts'

/** 一份预设声明的 `config`；除了 `plugins` 都原样保留。 */
export interface PresetConfig {
  plugins?: unknown
  [key: string]: unknown
}

const STAMP_ID = 'tool-plus-stamp'

function fingerprint(config: PresetConfig): string {
  return createHash('sha256').update(canonicalJson(config)).digest('hex').slice(0, 16)
}

/** 带上指纹。`config` 必须是从没被改过的原预设得来的。 */
export function stamp(config: PresetConfig & { plugins: readonly PresetRow[] }): PresetConfig {
  const mark: PresetRow = { ...DOC_ROW, id: STAMP_ID, config: { fingerprint: fingerprint(config) } }
  return { ...config, plugins: [...config.plugins, mark] }
}

/** 去掉指纹行；`intact` = 写出去之后没人改过。 */
export function readStamp(config: PresetConfig): { config: PresetConfig; intact: boolean } {
  if (!isRowList(config.plugins)) return { config, intact: false }
  const mark = config.plugins.find(({ id }) => id === STAMP_ID)
  if (mark === undefined) return { config, intact: false }
  const bare = { ...config, plugins: config.plugins.filter(row => row !== mark) }
  return { config: bare, intact: (mark.config as { fingerprint?: unknown } | undefined)?.fingerprint === fingerprint(bare) }
}
