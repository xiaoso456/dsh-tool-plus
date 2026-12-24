# zstd

Zstandard 压缩与解压。`unzstd` 等于 `zstd -d`，`zstdcat` 等于 `zstd -dc`，三个名字是同一份实现。行为对照官方 zstd。

代码：[`crates/dsh-cmds/src/cmds/zstdcmd.rs`](../../crates/dsh-cmds/src/cmds/zstdcmd.rs)

## 能力面

| 类别 | 参数 |
|---|---|
| 模式 | 默认压缩、`-d` 解压、`-t` 校验、`-l` 列表 |
| 输出 | `-c` 写到 stdout、`-o FILE` 指定输出、`-S SUF` 自定义后缀（默认 `.zst`，解压认 `.tzst`→`.tar`） |
| 文件 | `-f` 覆盖、`--rm` 成功后删除源文件（默认保留，符合 zstd 语义） |
| 级别 | `-1`..`-19`、`--fast[=N]`（负数级别） |
| 其它 | `-q` 静默、`-v` 打印大小、`-h`、`-V` |
| 调用名 | `unzstd` = `-d`；`zstdcat` = `-dc` |

## 与官方 zstd 的差异

| 项 | 本实现 | 官方 zstd |
|---|---|---|
| `-l` 输出 | 简化（compressed / uncompressed / ratio / name） | 带帧数与 checksum 列 |
| `-v` | 打印输入输出字节数 | 更详细的进度与比例 |
| 默认级别 | 3 | 3 |

## 明确拒绝的参数（报可读原因）

| 参数 | 原因 |
|---|---|
| `-D` / `--patch-from` | 字典文件未实现 |
| `-T` | 多线程压缩未实现（不启 zstdmt） |
| `--long` / `--ultra` / `--train` | 长距离模式、超高级别、字典训练均未实现 |
| `--format` | 只产出原生 zstd 帧（gzip/xz/lzma 输出不支持） |

## 设计要点

- 数字级别的解析：clap 只接受单字符短选项，`-19` 会被拆开；因此实现 `rewrite_argv`，把纯数字 token 改写成隐藏参数 `--level=N` 后再交给 clap。
- 输出先写 `<目标>.part` 再 rename，失败清理临时文件。
- `zstd` 默认**不删**源文件，只有 `--rm` 才删；这点与 gzip 相反，已在行为上对齐。

## 局限

- 字典、多线程、长距离模式未实现。
- 级别不能接在别的短选项后面：写 `-q -19`，不要写 `-q19`。
