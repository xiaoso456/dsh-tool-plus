# 随附的上游源码

这里是 `zstd`、`xz` 的命令行部分和 `xxd`，原样取自官方发布的源码，不要改动：上游的问题等上游修，跟着升级。`zstd` 和 `xz` 的库由 crate 提供，`build.rs` 会检查两边版本一致；`xxd` 不用库。

| 目录 | 来源 | 发布包 sha256 | 许可证 | 对应的库 |
|---|---|---|---|---|
| `zstd/` | zstd 1.6.0 的 `programs/*.{c,h}`、`LICENSE` | `2ba599ae2a257976278e7e71e998433a387bfd18aa7b78678229fd5d84f5e9b8` | BSD-3-Clause（官方为 BSD / GPLv2 双许可，这里取 BSD） | `zstd-sys` |
| `xz/` | XZ Utils 5.8.5 的 `src/xz/*.{c,h}`、`src/common` 里用到的文件、`COPYING.0BSD` | `7393bd41ebac79c9817547f27b599a55db5574978f5902453f5a9e6665fec789` | 0BSD | `liblzma-sys` |
| `xxd/` | Vim v9.2.1617 的 `src/xxd/xxd.c`（xxd 2026-06-16） | 文件本身 `f4f9812f9b83651e30040c83bd722651cc4656eb95b86a852edd1cd60e9b2fcd` | MIT | 无 |

`VERSION` 是我们加的。xz 的 `src/common/tuklib_*` 之外，`getopt` 在上游是 LGPL，没有放进来；Windows 用 `native/getopt.c`。

`xxd` 在 Windows 上缺的东西由 `native/xxd/` 补：源码会包含 `<unistd.h>`，那里放的是我们自己的一份。

## 更新

`xxd`：看 Vim 的 `src/xxd/xxd.c` 有没有变，取最新标签里的那份替换，改 `VERSION` 和上表，再按 testing.md 对比。Vim 几乎每天打标签，`xxd` 一年只改几次，没变就不用动。其余两个：

1. 看 `zstd-sys` / `liblzma-sys` 新版本带的库版本，下载同一版本的官方发布包，核对签名或 sha256。
2. 用新文件整个替换目录，改 `VERSION`、上表和 `Cargo.toml` 里固定的版本号。
3. 对照 xz 的 `CMakeLists.txt` 看命令行部分有没有新增文件或配置项，后者写进 `native/xz/config.h`。
4. 按 [`docs/shell-commands/testing.md`](../../../docs/shell-commands/testing.md) 跑一遍官方测试。
