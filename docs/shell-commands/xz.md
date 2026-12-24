# xz

LZMA2 压缩与解压。`unxz` 等于 `xz -d`，`xzcat` 等于 `xz -dc`，三个名字是同一份实现。行为对照 XZ Utils。

代码：[`crates/dsh-cmds/src/cmds/xzcmd.rs`](../../crates/dsh-cmds/src/cmds/xzcmd.rs)

## 能力面

| 类别 | 参数 |
|---|---|
| 模式 | 默认压缩、`-d` 解压、`-t` 校验、`-l` 列表 |
| 输出 | `-c` 写到 stdout、`-S SUF` 自定义后缀（默认 `.xz`，解压认 `.txz`→`.tar`） |
| 文件 | `-f` 覆盖、`-k` 保留源文件（**默认删除源文件**，符合 xz 语义） |
| 级别 | `-0`..`-9`、`-e` 极端模式、组合形式（`-9e`） |
| 完整性 | `--check=none\|crc32\|crc64\|sha256`（默认 crc64） |
| 其它 | `-q` 静默、`-v` 打印大小、`-h`、`-V` |
| 调用名 | `unxz` = `-d`；`xzcat` = `-dc` |

## 与 XZ Utils 的差异

| 项 | 本实现 | XZ Utils |
|---|---|---|
| 多流串接 | 支持（`XzDecoder::new_multi_decoder`） | 支持 |
| `-l` 输出 | 简化（compressed / uncompressed / ratio / name） | 带流数、块数、校验类型、内存用量 |
| `-v` | 打印输入输出字节数 | 更详细的进度与比例 |
| 默认级别 | 6 | 6 |

## 明确拒绝的参数（报可读原因）

| 参数 | 原因 |
|---|---|
| `-T` / `--threads` | 多线程模式未实现 |
| `--format=lzma\|raw` | 只产出/读取 xz 容器（lzma-alone、raw 未实现） |
| `--block-*` / `--memlimit-*` | 块控制与内存限制未实现 |

## 设计要点

- 数字级别与 zstd 一样用 `rewrite_argv` 预解析：`-9`、`-9e` 改写成 `--level=9`（+ `-e`）再交给 clap。
- `-e` 通过 `preset | LZMA_PRESET_EXTREME`（`0x8000_0000`）传给 liblzma。
- 输出先写 `<目标>.part` 再 rename，失败清理临时文件。

## 局限

- 单线程、无字典/块控制（均有明确原因）
