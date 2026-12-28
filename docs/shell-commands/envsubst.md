# envsubst

把 stdin 里的 `$VAR` / `${VAR}` 换成环境变量的值，也可以只替换指定的几个。行为对照 GNU gettext。

实测与 Linux 原版的差距见 [gaps.md](./gaps.md)。

代码：[`crates/dsh-cmds/src/cmds/envsubstcmd.rs`](../../crates/dsh-cmds/src/cmds/envsubstcmd.rs)

## 能力面

| 参数 | 行为 |
|---|---|
| （无） | stdin → stdout，替换所有 `$VAR` 与 `${VAR}`；未设置的变量替换为空串 |
| `SHELL-FORMAT` 操作数 | 只替换在该字符串里出现过的变量，其余引用原样保留（GNU 语义） |
| `-v` / `--variables` | 不读 stdin，按出现顺序逐行输出 SHELL-FORMAT 里引用的变量名（去重） |
| `-h` / `--help` | 帮助 |
| `-V` / `--version` | 版本 |

识别的变量名规则：`[A-Za-z_][A-Za-z0-9_]*`；`$` 后面不构成变量名时原样保留（`$`、`$1`、`$-`、`${}`、`${1}`、未闭合的 `${VAR` 都不改动）。

## 与 GNU envsubst 的差异

| 项 | 本实现 | GNU gettext |
|---|---|---|
| `-v` 无 SHELL-FORMAT | 报错退出 1（`missing SHELL-FORMAT`） | 同样要求操作数 |
| 其它 | 见 [gaps.md](./gaps.md) | — |

## 设计要点

- 扫描器只认 `$NAME` 与 `${NAME}` 两种形式，不做 shell 展开（无引号、无 `$( )`、无默认值语法），与 GNU 一致。
- 过滤集合按 **SHELL-FORMAT 里出现的引用** 计算，因此 `$FOO` 与 `${FOO}` 被视为同一个变量。
- 只看得到已导出的变量：`FOO=1` 之后要 `export FOO`，否则替换为空串。
