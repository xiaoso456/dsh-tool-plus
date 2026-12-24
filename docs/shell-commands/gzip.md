# gzip

DEFLATE 压缩与解压。`gunzip` 等于 `gzip -d`，`zcat` 等于 `gzip -dc`，三个名字是同一份实现。行为对照 GNU gzip 1.14。

代码：[`crates/dsh-cmds/src/cmds/gzipcmd.rs`](../../crates/dsh-cmds/src/cmds/gzipcmd.rs)

## 能力面

| 类别 | 参数 |
|---|---|
| 模式 | `-d` 解压、`-t` 校验、`-l` 列表、默认压缩 |
| 输出 | `-c` 写到 stdout、`-S SUF` 自定义后缀（默认 `.gz`，解压认 `.tgz`→`.tar`） |
| 文件 | `-k` 保留输入、`-f` 覆盖、`-r` 递归目录 |
| 头部 | `-n` 不写文件名与时间、默认写入（等同 `-N`） |
| 其它 | `-q` 静默、`-v` 打印压缩率、`-1`..`-9` / `--fast` / `--best`、`-h`、`-V` |
| 调用名 | `gunzip` = `-d`；`zcat` = `-dc` |

## 与 GNU gzip 1.14 的差异

| 项 | 本实现 | GNU gzip |
|---|---|---|
| `-v` 输出 | 只打印 `输入: 比例% -- replaced with 输出` | 还包含方法、crc 等细节 |
| `-l` 表头 | 简化版（compressed / uncompressed / ratio / name） | 带 CRC 列 |
| `-N` | 与默认行为相同（默认就写名字与时间） | 默认写，`-n` 关闭 |
| 错误码 | 1 硬错误、2 警告（如未知后缀） | 相同约定 |

## 明确拒绝的参数（报错并说明原因）

| 参数 | 原因 |
|---|---|
| `-a` / `--ascii` | 行尾转换在 Windows 无意义 |
| `--rsyncable` | 需要 rsync 专用分块，未实现 |
| `--synchronous` | 写入即 flush，无独立刷盘策略 |
| `-L` / `--license` | 不随内置命令分发许可证文本 |

## 设计要点

- 解压与压缩都走 `flate2`，流式 `io::copy`，不把整个文件读进内存。
- 输出先写 `<目标>.part` 再 `rename`，失败时删除临时文件，避免半截产物。
- `-l` 需要完整解压一遍才能得到原始大小（gzip 头部不存该值），与 GNU 行为一致。

## 局限

- `-r` 的符号链接语义、连接文件的报错尚未对齐
