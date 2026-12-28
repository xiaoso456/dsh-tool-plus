# uuidgen

生成 UUID（v1/v3/v4/v5/v6/v7）。行为对照 util-linux 2.41。

实测与 Linux 原版的差距见 [gaps.md](./gaps.md)。

代码：[`crates/dsh-cmds/src/cmds/uuidgencmd.rs`](../../crates/dsh-cmds/src/cmds/uuidgencmd.rs)

## 能力面

| 参数 | 行为 |
|---|---|
| （无） / `-r` / `--random` | v4 随机 UUID（默认） |
| `-t` / `--time` | v1 时间戳 UUID（UUID epoch 100ns；节点为随机值并置 multicast 位，不泄露真实 MAC） |
| `-m` / `--md5` | v3 命名空间 + 名字的 MD5 |
| `-s` / `--sha1` | v5 命名空间 + 名字的 SHA1 |
| `-6` / `--time-v6` | v6（可排序的时间戳布局，RFC 9562） |
| `-7` / `--time-v7` | v7（Unix 毫秒 + 随机尾） |
| `-n` / `--namespace` | 命名空间：`@dns` / `@url` / `@oid` / `@x500`，或 32 位十六进制 UUID（可带连字符） |
| `-N` / `--name` | 名字；与 `-x` 搭配时按十六进制串解释 |
| `-C` / `--count` | 生成个数（默认 1；0 报错） |
| `-x` / `--hex` | `--name` 按十六进制解码（不是输出格式开关） |
| `-h` / `--help` | 帮助 |
| `-V` / `--version` | 版本 |

多个类型开关同时出现时，**命令行上最后一个生效**（与 util-linux 的 getopt 行为一致）。`-m`/`-s` 必须同时给 `--namespace` 与 `--name`，否则报错退出 1。

## 与 util-linux uuidgen 的差异

| 项 | 本实现 | util-linux | 说明 |
|---|---|---|---|
| v1 节点 | 每次随机 6 字节并置 multicast 位 | 优先真实 MAC，取不到时随机 | 有意不读取本机 MAC：Windows 上取 MAC 要额外依赖，且泄露硬件地址没有收益 |
| v1 clock sequence | 每次随机 | 持久化并在时钟回拨时递增 | 批量生成仍唯一（时间戳按 index 递增），但不保证跨进程单调 |
| v6/v7 时钟序列 | v6 随机；v7 毫秒 + index + 随机尾 | libuuid 维护时钟状态 | 同一毫秒内不保证严格单调，RFC 只要求“尽量单调” |
| `-C` 批量 | 时间型按 index 递增时间戳 | 逐个调用生成 | 输出均为合法 UUID |
| 其它 | 见 [gaps.md](./gaps.md) | — | 输出小写、带连字符，与参考实现相同 |

## 设计要点

- 生成器只产出 16 字节，版本/变体位在最后一层统一写入，避免各版本各自拼位。
- v3/v5 用 `md-5` 与 `sha1` 两个 crate；SHA1 的 20 字节截到 16 字节。
- 随机源用 `rand::rng()`（操作系统熵），不是时间种子 PRNG。
- 命名空间解析先认四个别名，再按“去掉连字符后必须 32 位十六进制”校验，报错信息不区分大小写。

## 局限

- v1 不使用真实 MAC，v6/v7 不维护跨进程时钟状态——需要严格单调 UUID 的场合应使用数据库序列或 ULID。
- 没有实现 `--verbose` 等 util-linux 之外的新选项；当前 util-linux 2.41 的 uuidgen 选项已全覆盖。
