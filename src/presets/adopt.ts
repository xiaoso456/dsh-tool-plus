/**
 * 「用本插件的工具」：把一份预设里官方的工具和压缩换成本插件的，以及换回去。
 *
 * 官方工具行**关掉**而不是换掉：`@xiaoso/dsh-tool-plus` 作为包在**宿主面**加载时，自带的
 * profile 补丁已经挂了一行全局 `tool-plus`，服务所有会话；注册表按 scope 就近优先，预设在
 * **agent 面**再挂同名工具，就会盖掉宿主那份。agent 面也不能挂我们自己：那是第二个
 * `apply()` 实例，settings 注入永不触发（2026-08-25 hashline 事故的根因）。
 *
 * 只有布尔 `true` 才算关掉：`!!js` 表达式到挂载时才求值，这里要的是无条件关闭。
 *
 * 按**模块名**认行，不按 id：id 是写预设的人随便起的，行也可能放在 group 里。
 * 整组关掉的 group 不会挂载，不看也不动。
 * @module @xiaoso/dsh-tool-plus/presets/adopt
 */

import type { OfficialPartValue } from '../rpc/presets.ts'
import { activeRows, mapActiveRows, type PresetRow } from './rows.ts'

/** 官方工具模块 → 它的名字。顺序就是报告的顺序。 */
const OFFICIAL_TOOLS: Readonly<Record<string, OfficialPartValue>> = {
  '@deepseek-ai/dsh-tool-bash': 'tool-bash',
  '@deepseek-ai/dsh-tool-pwsh': 'tool-pwsh',
  '@deepseek-ai/dsh-tool-fs': 'tool-fs',
  '@deepseek-ai/dsh-tool-fs-search': 'tool-fs-search',
}

/** 官方压缩模块 → 继承它的我们的模块。压缩按会话工作，只能挂在 agent 面，所以是换模块。 */
export const COMPACTION_MODULES: Readonly<Record<string, string>> = {
  '@deepseek-ai/dsh-compaction-basic': '@xiaoso/dsh-tool-plus/compaction',
  '@deepseek-ai/dsh-compaction-tool-result-pruner': '@xiaoso/dsh-tool-plus/tool-result-pruner',
}

const OFFICIAL_COMPACTION = Object.fromEntries(Object.entries(COMPACTION_MODULES).map(([official, ours]) => [ours, official]))

function mountedModules(rows: readonly PresetRow[]): ReadonlySet<unknown> {
  return new Set(activeRows(rows).map(row => row.name))
}

/** 这份 plugins 是否挂着我们的压缩：没挂的预设不受「压缩」设置影响。 */
export function mountsOurCompaction(rows: readonly PresetRow[]): boolean {
  const mounted = mountedModules(rows)
  return Object.values(COMPACTION_MODULES).every(name => mounted.has(name))
}

/**
 * 压缩能不能换。引擎与清理器必须成对：只换一个，另一个仍按官方规则改同一段历史。
 * 缺一个可能是官方改了包名，认不出来，所以那时整组保持原样。
 */
function canSwapCompaction(rows: readonly PresetRow[]): boolean {
  const mounted = mountedModules(rows)
  return Object.entries(COMPACTION_MODULES).every(([official, ours]) => mounted.has(official) || mounted.has(ours))
    && !mountsOurCompaction(rows)
}

/** 换上我们的压缩，行 id 与配置不动。不能成对就原样返回。 */
export function withOurCompaction(rows: readonly PresetRow[]): PresetRow[] {
  if (!canSwapCompaction(rows)) return [...rows]
  return mapActiveRows(rows, row => ({ ...row, name: COMPACTION_MODULES[String(row.name)] ?? row.name }))
}

/** 还在用官方实现、{@link adoptPlugins} 会换掉的部分。 */
export function officialParts(rows: readonly PresetRow[]): OfficialPartValue[] {
  const active = activeRows(rows)
  return [
    ...Object.entries(OFFICIAL_TOOLS)
      .filter(([module]) => active.some(row => row.name === module && row.disabled !== true))
      .map(([, part]) => part),
    ...(canSwapCompaction(rows) ? ['compaction' as const] : []),
  ]
}

/** 换成本插件的工具和压缩，别的行一概不动。再换一次结果不变。 */
export function adoptPlugins(rows: readonly PresetRow[]): PresetRow[] {
  return mapActiveRows(withOurCompaction(rows), row => (
    String(row.name) in OFFICIAL_TOOLS && row.disabled !== true ? { ...row, disabled: true } : row
  ))
}

/**
 * {@link adoptPlugins} 的反向：被它动过的行照 `declared`（预设原本的声明）还原，其余保留。
 * 声明里没有的行是用户自己加的，不还原。
 */
export function releasePlugins(rows: readonly PresetRow[], declared: readonly PresetRow[]): PresetRow[] {
  const originals = activeRows(declared)
  const original = (row: PresetRow, module: string): PresetRow | undefined => {
    const same = originals.filter(({ name }) => name === module)
    return same.find(({ id }) => id === row.id) ?? same[0]
  }
  return mapActiveRows(rows, (row) => {
    const module = String(row.name)
    if (module in OFFICIAL_TOOLS) {
      const source = original(row, module)
      if (source === undefined || row.disabled !== true) return row
      const { disabled: _switchedOff, ...rest } = row
      return 'disabled' in source ? { ...rest, disabled: source.disabled } : rest
    }
    const official = OFFICIAL_COMPACTION[module]
    return official !== undefined && original(row, official) !== undefined ? { ...row, name: official } : row
  })
}
