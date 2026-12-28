# free

显示内存与交换区的总量、已用、可用、缓存和提交量。排版对照 procps-ng 4.0.4。

实测与 Linux 原版的差距见 [gaps.md](./gaps.md)。

代码：[`crates/dsh-cmds/src/cmds/freecmd.rs`](../../crates/dsh-cmds/src/cmds/freecmd.rs)

## 能力面

| 参数 | 行为 |
|---|---|
| （无） | 默认按 KiB 输出；procps 4.x 的 11 字符列宽与表头 |
| `-b` / `--bytes` | 字节 |
| `-k` / `--kibi`，`-m` / `--mebi`，`-g` / `--gibi` | KiB / MiB / GiB（1024 进制） |
| `--tebi`，`--pebi` | TiB / PiB |
| `--kilo`，`--mega`，`--giga`，`--tera`，`--peta` | KB / MB / GB / TB / PB（1000 进制） |
| `-h` / `--human` | 人类可读，算法照抄 procps `scale_size`：`999B`、`1.0Ki`、`16Gi`，binary 带 `i` |
| `--si` | 1000 进制；未指定单位时默认输出也从 KiB 变为 KB |
| `-w` / `--wide` | 把 `buff/cache` 拆成 `buffers` 与 `cache` 两列 |
| `-l` / `--lohi` | 额外打印 Low/High 两行；**仅 Unix**，Windows 明确拒绝（无 low/high 内存划分） |
| `-L` / `--line` | 单行短标签：`SwapUse … CachUse … MemUse … MemFree …` |
| `-t` / `--total` | 追加 `Total:` 行（内存 + swap 的 total/used/free） |
| `-v` / `--committed` | 追加 `Comm:` 行（commit limit / committed / 剩余） |
| `-s` / `--seconds N` | 每 N 秒重复；支持小数 |
| `-c` / `--count N` | 重复 N 次；单独给 `-c` 时按 1 秒间隔重复（与 procps 一致） |
| `--help`，`-V` / `--version` | 帮助与版本 |

多个单位开关同时出现时报错 `Multiple unit options don't make sense.`（与 procps 相同）。`-s` 非正数、`-c 0` 均报错退出 1。

## 与 procps-ng free 的差异

| 项 | 本实现 | procps-ng | 说明 |
|---|---|---|---|
| Windows 的 `free` 列 | `available - SystemCache` | 无 Windows 实现 | Windows 不暴露 Linux 的 `MemFree`；拆出 cache 后保证 `free + buff/cache = available`，列可相加 |
| Windows 的 `buff/cache` | `GetPerformanceInfo::SystemCache × page size` | — | 是系统缓存页的近似，不是 Linux 的 `Cached + SReclaimable` |
| `buffers` / `shared` | Windows 恒为 0 | 真实值 | Windows 无对应计数器；文档明示，不伪造 |
| swap | `TotalPageFile - TotalPhys`、`AvailPageFile - AvailPhys` 差值近似 | swap 分区精确值 | Windows 的分页文件与 Linux swap 语义不同 |
| `-l` | Windows 拒绝并说明原因；Unix 正常 | 始终支持 | Windows 无 Low/High 划分 |
| 文案 / 表头 | 固定英文 ASCII | 受 gettext/locale 影响 | 跨平台可复现；locale 翻译不实现 |
| `--help` | clap 生成的帮助 | procps 自带帮助 | 选项集合一致，排版不同 |
| 数值精度 | `u64`，整数截断；`-h` 按 procps 的位数规则 | `unsigned long` | 几十 GB 内存无溢出风险 |

## 设计要点

- 平台采样与格式化分离：`sample()` 返回 `Snapshot`，`render()` 是纯函数，单测用合成快照钉死列宽与数值。
- procps 的 `scale_size` 逐条照抄：默认 `bytes / base`（KiB/KB）、显式单位按指数、human 先试 4/5 字符的 `%.1f` 再退整数，binary 后缀加 `i`。
- 表头与行都用 9 字符标签位 + 11 字符数值位 + 一个分隔空格，和 procps 的 `print_head_col`/`%11s` 一致。
- Windows 采样同时读 `GlobalMemoryStatusEx`（物理内存、pagefile）与 `GetPerformanceInfo`（SystemCache、Commit 计数）；`free + buff/cache = available` 是刻意维持的不变量。
- macOS 用 `sysctlbyname` 与 `host_statistics64`；Linux 解析 `/proc/meminfo`，`Cached + SReclaimable` 作为 cache，`Shmem` 作为 shared，`MemTotal - MemAvailable` 作为 used（procps 4 语义）。

## 局限

- Windows 的 `free`、`buff/cache`、swap 都是近似值（理由见上）；需要精确值时用任务管理器或 `Get-CimInstance Win32_OperatingSystem`。
- `shared` 与 `buffers` 在 Windows 恒为 0，不是真实数据。
- 没有 gettext 本地化，表头固定英文。
- `-s` 不带 `-c` 时无限循环，靠 Ctrl-C 结束（与 procps 相同）。
