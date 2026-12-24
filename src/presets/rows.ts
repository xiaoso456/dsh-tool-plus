/**
 * preset 组合的**行模型**：官方声明式 preset 的 `config.plugins` 就是一棵
 * Cordis entry list，本模块是它唯一的读写口径。
 *
 * 宿主给我们的已经是解析好的对象树（`configEditor` 的 `inherited` / `override`，
 * 以及 `entry.options.config`），所以这里没有 YAML 文本层。
 *
 * 三条纪律：
 * - **形状判定照抄官方**：顶层必须是行列表，且每一行是带非空字符串 `name`
 *   的映射（官方 `entryListProblem` 同款）。不满足就一律不处理。
 * - **group 一起看**：行可以嵌在 group 里，要找某个模块得走完整棵树；整组关掉的
 *   group 不挂载，{@link activeRows} 与 {@link mapActiveRows} 都不进去。
 * - **绝不原地改**：所有改写都返回新对象，输入保持可比较。
 * @module @xiaoso/dsh-tool-plus/presets/rows
 */

/** 一行 Cordis 配置项的最小子集（其余键原样透传）。 */
export interface PresetRow {
  id?: unknown
  name?: unknown
  group?: unknown
  disabled?: unknown
  isolate?: unknown
  config?: unknown
  [key: string]: unknown
}

/** 行 id 的取值（非空字符串才认）。 */
export function rowId(row: PresetRow): string | undefined {
  return typeof row.id === 'string' && row.id.length > 0 ? row.id : undefined
}

/** 判定一份 `plugins` 值是不是合法的顶层行列表。 */
export function isRowList(value: unknown): value is PresetRow[] {
  return Array.isArray(value) && value.every((row: unknown) => {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) return false
    const { name } = row as PresetRow
    return typeof name === 'string' && name.length > 0
  })
}

/** 这一行是不是 group 载体（group 的子行在 `config` 里）。 */
function isGroupRow(row: PresetRow): row is PresetRow & { config: PresetRow[] } {
  return row.group === true && Array.isArray(row.config)
}

/** 会参与挂载的每一行，group 自己和它的子行都在内。 */
export function activeRows(rows: readonly PresetRow[]): PresetRow[] {
  return rows.flatMap(row => (isGroupRow(row) && row.disabled !== true ? [row, ...activeRows(row.config)] : [row]))
}

/** 逐行改写 {@link activeRows} 里的行，保持原来的结构和顺序。 */
export function mapActiveRows(rows: readonly PresetRow[], change: (row: PresetRow) => PresetRow): PresetRow[] {
  return rows.map(row => change(isGroupRow(row) && row.disabled !== true
    ? { ...row, config: mapActiveRows(row.config, change) }
    : row))
}

/**
 * 展平一棵行树（含 group 嵌套），键为 `父/子` 形式的路径。没写 id 的行用模块名。
 * @returns 路径 → 行。
 */
export function flattenRows(rows: readonly PresetRow[], prefix = ''): Map<string, PresetRow> {
  const out = new Map<string, PresetRow>()
  for (const row of rows) {
    const path = prefix + (rowId(row) ?? String(row.name))
    out.set(path, row)
    if (isGroupRow(row)) for (const [nested, child] of flattenRows(row.config, `${path}/`)) out.set(nested, child)
  }
  return out
}

/**
 * `!!js` 表达式标记：entry-list 方言把它解析成 `{ __jsExpr: <源码> }`。它对我们是
 * **标量**——一整段待求值的源码，不是可以逐键比较的结构。
 */
function isJsExpr(value: unknown): value is { __jsExpr: string } {
  return typeof value === 'object' && value !== null
    && Object.keys(value).length === 1
    && typeof (value as { __jsExpr?: unknown }).__jsExpr === 'string'
}

/**
 * 收集一行自己的叶子：行内点号路径 → 值（不含 `id`，不含 group 的子行）。
 *
 * 值用 JSON 写法而不是 `String()`：字符串 `"false"` 与布尔 `false` 对 Loader 语义相反，
 * 都显示成 `false` 会把一处真实差异藏起来。
 */
export function rowLeaves(row: PresetRow): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (value: unknown, path: string): void => {
    if (isJsExpr(value)) out.set(path, `!!js ${value.__jsExpr}`)
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`))
    else if (value !== null && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) walk(nested, `${path}.${key}`)
    } else out.set(path, JSON.stringify(value) ?? '')
  }
  for (const [key, value] of Object.entries(row)) {
    // 行身份不是内容；group 的子行由 flattenRows 单独寻址。
    if (key === 'id' || (key === 'config' && isGroupRow(row))) continue
    walk(value, key)
  }
  return out
}

/** 键排过序的 JSON：内容相同的两份配置得到同一段文字，和键的先后无关。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value ?? null, (_key, inner: unknown) => (
    typeof inner === 'object' && inner !== null && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner
  ))
}

/** 深比较（两侧都是 YAML/JSON 值，无函数与原型差异）。 */
export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b)
}
