# zstd

`.zst` 压缩与解压。`unzstd` 等于 `zstd -d`，`zstdcat` 等于 `zstd -dcf`。

**就是官方的 zstd 1.6.0 命令行**，源码在 [`crates/dsh-cmds/vendor/zstd/`](../../crates/dsh-cmds/vendor/)，参数、输出和退出码都由它决定，用法见 `zstd -H`。字典（`--train`、`-D`）、多线程（`-T0`）、`--long`、`--ultra`、`--patch-from`、`-l`、`-b` 都在；和发行版一样能读写 `--format=gzip|xz|lzma`，也能读 v0.1 起的旧格式。

代码：[`crates/dsh-cmds/src/native.rs`](../../crates/dsh-cmds/src/native.rs) 只负责把参数交给它。

## 要知道的

- `zstdcat 文件` 不看后缀，`x.zstd` 也能读。`zstd -d x.zstd` 会报 `unknown suffix`，官方也是这样；写成 `zstd -d x.zstd -o x` 或 `zstd -dc x.zstd`。
- 默认保留输入文件，`--rm` 才删，与 gzip、xz 相反。
- 官方的 zstd 用 `zcat`、`xz` 等名字启动时会换一种格式；这里这些名字属于 gzip 和 xz。
- 在 Windows 上输出的文字不带 `\r`，与 Linux 一样。
- 官方 1.6.0 在 Windows 上的问题，我们不改，等上游：
  - `--output-dir-flat` 发现不了用 `/` 写的、或只有大小写不同的重名，加 `-f --rm` 会**丢掉其中一个文件**。上游已修（[#5142](https://github.com/meta/zstd/pull/5142)），在 1.6.0 之后的版本里。
  - 没有 `--output-dir-mirror`。
  - `-r` 会跳过没有“存档”属性的文件，例如只读文件。
- Windows 没有 `SIGPIPE`：读的一方提前退出时，命令安静结束，退出码是 141（`native/closed_pipe.c`）。
