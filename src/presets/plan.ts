/**
 * 一份预设现在怎么样，以及每个动作之后它该是什么样。**纯函数**，落盘由宿主的
 * `ctx.configEditor.edit()` 做。
 *
 * 所有预设是同一条规则：**原预设 + 本插件的改动**。
 * - 自带的两份：原预设是它们跟随的官方预设，改动见 `rebase.ts`；
 * - 其他预设（别的插件带来的、用户自己写的）：原预设是它自己的声明，改动见 `adopt.ts`；
 * - DSH 内置的预设不改，只能还原：旧版本的本插件改过它们。
 * @module @xiaoso/dsh-tool-plus/presets/plan
 */

import type { PresetActionValue, PresetStatusValue } from '../rpc/presets.ts'
import { adoptPlugins, mountsOurCompaction, officialParts, releasePlugins } from './adopt.ts'
import { changesBetween } from './changes.ts'
import { rebasePlugins } from './rebase.ts'
import { isRowList, sameValue, type PresetRow } from './rows.ts'
import { readStamp, stamp, type PresetConfig } from './stamp.ts'

/** 判定所需的全部事实。配置来自宿主，形状未知。 */
export interface PresetFacts {
  /** 是不是本插件自带的。 */
  own: boolean
  /** 是不是 DSH 内置的。 */
  builtIn: boolean
  /** 生效的配置。 */
  current: PresetConfig
  /** 声明它的包（或用户）写的原配置，不含 profile 覆盖。 */
  declared: PresetConfig
  /** 自带的：它跟随的官方预设声明的 plugins。 */
  official?: unknown
}

/** 面板要知道的、能从配置看出来的部分。 */
export type PresetReading = Pick<PresetStatusValue, 'on' | 'official' | 'ourCompaction' | 'edited' | 'outdated' | 'changes'> & {
  /** plugins 不是合法的行列表：不猜，也不改。 */
  readable: boolean
  /** 没有可换的东西时，开关对它没有意义。 */
  replaceable: boolean
}

export type PresetTransition = { ok: true; config: PresetConfig } | { ok: false; reason: string }

/** 更新到最新版是什么样；推不出来时为空。 */
function latestPlugins({ own, declared, official }: PresetFacts): readonly PresetRow[] | undefined {
  const original = isRowList(declared.plugins) ? declared.plugins : undefined
  if (!own) return original && adoptPlugins(original)
  const derived = rebasePlugins(official)
  // 官方预设不在或变了形状：退回随包的那份，它至少是完整的。
  return derived.ok ? derived.plugins : original
}

/** 去掉指纹后的当前配置，以及里面有没有用户自己的改动。 */
function readCurrent({ current, declared }: PresetFacts): { config: PresetConfig; edited: boolean } {
  const { config, intact } = readStamp(current)
  return { config, edited: !intact && !sameValue(config, declared) }
}

export function readPreset(facts: PresetFacts): PresetReading {
  const { config, edited } = readCurrent(facts)
  const latest = latestPlugins(facts)
  if (!isRowList(config.plugins)) {
    return { readable: false, replaceable: false, on: false, official: [], ourCompaction: false, edited, outdated: facts.own && latest !== undefined, changes: [] }
  }
  const official = officialParts(config.plugins)
  const original = isRowList(facts.declared.plugins) ? officialParts(facts.declared.plugins) : official
  // 工具换了就算开着；只有原预设不带官方工具时才看压缩。
  const decisive = original.some(part => part !== 'compaction') ? official.filter(part => part !== 'compaction') : official
  const replaceable = original.length > 0
  const on = facts.own || (replaceable && decisive.length === 0)
  const changes = on && latest !== undefined ? changesBetween(config.plugins, latest) : []
  return { readable: true, replaceable, on, official, ourCompaction: mountsOurCompaction(config.plugins), edited, outdated: changes.length > 0, changes }
}

/**
 * 做完一个动作后这份预设的完整配置。
 * - `sync`：只把官方的部分换成本插件的，用户的改动都留着；
 * - `release`：换回去。没有用户改动时直接是原预设，有就逐行还原；
 * - `update`：整份换成最新版，用户的改动不保留。
 */
export function planPresetAction(facts: PresetFacts, action: PresetActionValue): PresetTransition {
  const { own, builtIn, declared } = facts
  if (builtIn && action !== 'release') return { ok: false, reason: 'this preset is built into DSH and stays as it is; use one of the Tool Plus presets instead' }
  if (action === 'update') {
    const latest = latestPlugins(facts)
    if (latest === undefined) return { ok: false, reason: 'the original of this preset has no readable plugin list' }
    // 和声明一样就交回声明本身，宿主会删掉覆盖，以后直接跟着声明走。
    return { ok: true, config: sameValue(latest, declared.plugins) ? declared : stamp({ ...declared, plugins: latest }) }
  }

  const { config, edited } = readCurrent(facts)
  if (action === 'release') {
    if (own) return { ok: false, reason: 'this preset ships with the plugin; there is no other version of it to go back to' }
    if (!edited) return { ok: true, config: declared }
  }
  const { plugins } = config
  if (!isRowList(plugins)) return { ok: false, reason: 'the plugin list of this preset is not a readable row list' }
  if (action === 'release') {
    return { ok: true, config: { ...config, plugins: releasePlugins(plugins, isRowList(declared.plugins) ? declared.plugins : []) } }
  }
  if (officialParts(plugins).length === 0) return { ok: true, config: facts.current }
  const next = { ...config, plugins: adoptPlugins(plugins) }
  return { ok: true, config: edited ? next : stamp(next) }
}
