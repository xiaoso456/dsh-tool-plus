# 补充的 shell 命令

系统里常缺、由 `@xiaoso/dsh-tool-plus-cmds` 补上的 18 条命令。它是一个普通的可执行程序（源码在 [`crates/dsh-cmds/`](../../crates/dsh-cmds/)），支持 Windows、macOS、Linux 的 x64 与 arm64，随插件作为可选依赖安装。

插件启动时，在命令包自己的目录里（`bin/<系统>/commands/`）给每个命令建一个指向程序的硬链接，几乎不占空间，再把这个目录加在 shell 的 `PATH` 最后。脚本、`xargs`、`find -exec` 里也能用。每处安装的插件用自己的那份，升级或卸载时跟着包一起换掉。

设置页「全局 → 原生组件」会试着运行它们；点「重新检测」会把缺的链接补上。

**只在系统没有时才补**：`PATH` 前面有同名程序，或命令面板里改过这条命令，就用你的。唯一的例外是 Windows 自带的 `tree.com`，它不是 Unix 的 `tree`，按没有处理；但脚本里仍会用到它。

把 `PATH` 整个换掉（如 `export PATH=/usr/bin`）之后，这些命令就找不到了。

| 命令 | 用途 | 说明 |
|---|---|---|
| `zip` | 创建、更新、检查 ZIP | [zip.md](./zip.md) |
| `gzip` `gunzip` `zcat` | `.gz` 压缩与解压 | [gzip.md](./gzip.md) |
| `xz` `unxz` `xzcat` | `.xz` 压缩与解压 | [xz.md](./xz.md) |
| `zstd` `unzstd` `zstdcat` | `.zst` 压缩与解压 | [zstd.md](./zstd.md) |
| `tree` | 树形列目录 | [tree.md](./tree.md) |
| `bc` | 任意精度计算 | [bc.md](./bc.md) |
| `envsubst` | 替换文本里的环境变量 | [envsubst.md](./envsubst.md) |
| `hexdump` `hd` | 查看二进制内容 | [hexdump.md](./hexdump.md) |
| `rev` | 逐行反转 | [rev.md](./rev.md) |
| `uuidgen` | 生成 UUID | [uuidgen.md](./uuidgen.md) |
| `free` | 查看内存 | [free.md](./free.md) |

每篇写明支持哪些参数、与原版的差异、拒绝哪些参数。行为以 Linux 上的命令为准，压缩命令还要用官方测试验收，见 [testing.md](./testing.md)。`gzip`、`xz`、`zstd`、`bc`、`zip`、`tree` 之外的还没对齐，已知差距见 [gaps.md](./gaps.md)。

## 加一条命令

1. 先确认真的缺：引擎没有内建（`shellBuiltins()`），常见系统也不带。
2. 对着原版手册列参数。能支持的照原样支持；不支持的要报错并说明原因，不能悄悄忽略。
3. 实现放 `crates/dsh-cmds/src/cmds/`，在 `mod.rs` 的 `COMMAND_NAMES` 和分发处登记，再加进 `src/tools/bash/dsh-cmds.ts` 的 `DSH_CMDS_COMMANDS`。
4. 单测写在同一个文件里，用 `cargo test --manifest-path crates/dsh-cmds/Cargo.toml` 跑。
5. 在这里加一行和一篇说明。发布流程见 `.github/workflows/dsh-cmds.yml`。
