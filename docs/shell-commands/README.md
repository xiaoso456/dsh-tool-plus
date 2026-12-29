# 补充的 shell 命令

系统里常缺、由 `@xiaoso/dsh-tool-plus-cmds` 补上的 21 条命令。它是一个普通的可执行程序（源码在 [`crates/dsh-cmds/`](../../crates/dsh-cmds/)），支持 Windows、macOS、Linux 的 x64 与 arm64，随插件作为可选依赖安装。

插件启动时，在命令包自己的目录里（`bin/<系统>/commands/`）给每个命令建一个指向程序的硬链接，几乎不占空间，再把这个目录加在 shell 的 `PATH` 最后。脚本、`xargs`、`find -exec` 里也能用。每处安装的插件用自己的那份，升级或卸载时跟着包一起换掉。

设置页「全局 → 原生组件」会试着运行它们；点「重新检测」会把缺的链接补上。

**只在系统没有时才补**：`PATH` 前面有同名程序，或命令面板里改过这条命令，就用你的。唯一的例外是 Windows 自带的 `tree.com`，它不是 Unix 的 `tree`，按没有处理；但脚本里仍会用到它。

把 `PATH` 整个换掉（如 `export PATH=/usr/bin`）之后，这些命令就找不到了。

| 命令 | 用途 | 说明 |
|---|---|---|
| `zip` | 创建、更新、检查 ZIP | [zip.md](./zip.md) |
| `unzip` `zipinfo` | 解压、查看、检查 ZIP | [unzip.md](./unzip.md) |
| `gzip` `gunzip` `zcat` | `.gz` 压缩与解压 | [gzip.md](./gzip.md) |
| `xz` `unxz` `xzcat` | `.xz` 压缩与解压 | [xz.md](./xz.md) |
| `zstd` `unzstd` `zstdcat` | `.zst` 压缩与解压 | [zstd.md](./zstd.md) |
| `tree` | 树形列目录 | [tree.md](./tree.md) |
| `bc` | 任意精度计算 | [bc.md](./bc.md) |
| `envsubst` | 替换文本里的环境变量 | [envsubst.md](./envsubst.md) |
| `hexdump` `hd` | 查看二进制内容 | [hexdump.md](./hexdump.md) |
| `xxd` | 查看二进制内容，或从文本还原 | [xxd.md](./xxd.md) |
| `rev` | 逐行反转 | [rev.md](./rev.md) |
| `uuidgen` | 生成 UUID | [uuidgen.md](./uuidgen.md) |
| `free` | 查看内存 | [free.md](./free.md) |

每篇写明支持哪些参数、与原版的差异、拒绝哪些参数。行为以 Linux 上的命令为准，压缩命令还要用官方测试验收，见 [testing.md](./testing.md)。还缺的功能见 [gaps.md](./gaps.md)。

## 移植原则

行为以 Linux 上的命令为准。实现按下面的次序选，前一种行不通再看后一种：

1. **官方源码**：能不改就编进来的，直接用，随上游升级。`xz`、`zstd`、`xxd` 是这样做的。
2. **知名、有人维护的库**：先看 uutils（`coreutils`、`util-linux`、`procps`、`findutils`），再看 crates.io 上常用的库。用之前拿它与 Linux 原版逐条对比，看这几点：参数全不全、Windows 和 macOS 能不能用、有没有正式发布、速度。
3. **自己写**：前两种都不合适才写。以官方源码、手册和实际输出为准，不凭印象；为什么没用现成的，写进那条命令的说明。

不论哪一种：

- **不维护上游代码的补丁**。上游的问题写进那条命令的说明，等它修；非改不可，就换下一种做法。
- **先用现成的测试**：官方测试能用的都跑一遍，许可允许的放进 `crates/dsh-cmds/tests/`。没有官方测试，或覆盖不够，就把原版当标准答案，写几百个场景逐条对比输出、报错和退出码。做法见 [testing.md](./testing.md)。
- **动手前核对上游版本**，以最新的正式版为准，并记下版本号和日期。
- **有意与原版不同的都写明**：原版丢数据、崩溃或在 Windows 上行不通时才这样做。
- 用到或参照的代码，许可声明写进 `crates/dsh-cmds/THIRD_PARTY_NOTICES.md`。

现在各命令用的是什么：

| 命令 | 实现 | 对照 |
|---|---|---|
| `xz` 系、`zstd` 系 | 官方 C 源码 | 官方测试 |
| `xxd` | 官方 C 源码 | Vim 的测试，Ubuntu 和 Git 带的 xxd |
| `gzip` 系 | 自己写，压缩用 zlib 库 | gzip 1.14 及其测试 |
| `zip` | 自己写，格式用 `zip` 库 | zip 3.0 |
| `unzip` 系 | 自己写，解压用 `zip` 库，参照 Info-ZIP 源码 | Ubuntu 的 unzip 6.0-29ubuntu1、Debian 和 libarchive 的测试 |
| `tree` | 自己写，忽略规则用 `ignore` 库 | tree 2.3.2 |
| `bc` | 自己写，`-l` 的函数取自 Gavin Howard 的 bc | GNU bc、Gavin Howard 的测试 |
| `hexdump` | 自己写，参照 util-linux 源码 | util-linux 2.42.4 及其测试 |
| `rev` | 自己写，参照 util-linux 源码 | util-linux 2.42.4 及其测试 |
| `uuidgen` | 自己写，摘要算法用 `md-5`、`sha1` 库 | util-linux 2.42.4 及其测试 |
| `free` | 自己写 | procps-ng 4.0.8 及其测试 |
| `envsubst` | 自己写 | GNU gettext 0.23.2 |

压缩算法的来历：

- zstd、xz、zlib 都是原版的 C 代码，由 `zstd-sys`、`liblzma-sys`、`libz-sys` 打包编译，它们不改源码。`gzip`、`zip`、`unzip` 的 deflate 用的是这份 zlib；依赖里的 `zlib-rs` 是 `zip` 库带进来的，没有生效。
- `zip`、`unzip` 的 bzip2 不是原版，是第三方用 Rust 重写的 [`libbz2-rs`](https://crates.io/crates/libbz2-rs-sys)。

`hexdump`、`rev`、`uuidgen`、`free` 都拿 uutils 的实现比过，没有用上的原因写在各自的说明里。

## 加一条命令

1. 先确认真的缺：引擎没有内建（`shellBuiltins()`），常见系统也不带。
2. 按上面的原则选实现，对着原版手册列参数。能支持的照原样支持；不支持的要报错并说明原因，不能悄悄忽略。
3. 实现放 `crates/dsh-cmds/src/cmds/`，在 `mod.rs` 的 `COMMAND_NAMES` 和分发处登记，再加进 `src/tools/bash/dsh-cmds.ts` 的 `DSH_CMDS_COMMANDS`。
4. 测试放 `crates/dsh-cmds/tests/`，走编译好的程序，用 `cargo test --manifest-path crates/dsh-cmds/Cargo.toml` 跑。
5. 在这里加一行和一篇说明。发布流程见 `.github/workflows/dsh-cmds.yml`。
