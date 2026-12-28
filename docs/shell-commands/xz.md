# xz

`.xz` 压缩与解压。`unxz` 等于 `xz -d`，`xzcat` 等于 `xz -dc`。

**就是官方的 XZ Utils 5.8.5 命令行**，源码在 [`crates/dsh-cmds/vendor/xz/`](../../crates/dsh-cmds/vendor/)，参数、输出和退出码都由它决定，用法见 `xz -H`。多线程（`-T`）、`--format=lzma|raw`、过滤器链、`--block-size`、`--memlimit`、`-l`、`--files` 都在，也能读 `.lz`。

代码：[`crates/dsh-cmds/src/native.rs`](../../crates/dsh-cmds/src/native.rs) 只负责把参数交给它，[`native/xz/config.h`](../../crates/dsh-cmds/native/xz/config.h) 代替 `configure` 的结果。

## 与发行版的差异

- 只有英文，没有翻译。
- 在 Windows 上输出的文字不带 `\r`，与 Linux 一样。
- 没有编入 Landlock、pledge 等沙箱。
- 没有 `lzma`、`unlzma`、`lzcat` 这几个旧名字，用 `xz --format=lzma`；读取时会自动识别。
