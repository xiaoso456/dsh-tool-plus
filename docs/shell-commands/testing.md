# 用官方测试验收压缩命令

`gzip`、`zstd`、`xz` 要与 Linux 上的一致，所以除了 `crates/dsh-cmds/tests/`，改动它们或更新 `vendor/` 之后还要在 Linux 上跑各项目自己的测试。这些测试不放进仓库：gzip 的是 GPL。

准备：编译 `cargo build --release`，建一个目录，里面用 `gzip`、`gunzip`、`zcat`、`zstd`、`unzstd`、`zstdcat`、`xz`、`unxz`、`xzcat` 这些名字链接到 `dsh-cmds`，再下载对应版本的官方发布包。**用普通用户跑**，root 不受目录权限限制，有几项会失败或跳过。

| 测试 | 怎么跑 |
|---|---|
| gzip 1.14 `tests/` | 上面的目录放在 `PATH` 最前，设 `srcdir`、`abs_srcdir` 为测试目录，逐个 `bash <测试>`；`help-version` 另要 `built_programs` 和 `VERSION`。`z*` 脚本的测试与我们无关 |
| zstd `tests/cli-tests/run.py` | `--zstd`、`--datagen`、`--zstdgrep`、`--zstdless` |
| zstd `tests/playTests.sh` | 设 `ZSTD_BIN`、`DATAGEN_BIN` |
| xz `tests/test_files.sh`、`test_suffix.sh`、`test_compress.sh` | 参数是放着 `xz` 的目录；`decode_byte_by_byte` 用一个调用 `xz -dc` 的脚本代替 |

已知不会通过的：

- gzip `hufts`：第二个样本既损坏又不完整，报的是另一句，退出码相同。
- zstd 里把自己链接成 `zcat`、`gzcat`、`xz`、`lzma` 等名字的那几步，跳过即可。
- zstd `compression/levels.sh` 的 `--max` 要 8 GB 以上内存，不够时换成 `--ultra -22`。
- 在 Windows 上 gzip 还有两项：`help-version`（没有真正的 `/dev/full`）和 `pipe-output`（没有 `SIGPIPE`）。

在 Windows 上跑 zstd 的测试：`playTests.sh` 可以直接用 Git Bash 跑，应当全过。`cli-tests/run.py` 不是为 Windows 写的，要在副本里改成用 `sh` 启动脚本、用复制代替符号链接、`PATH` 用 `;` 分隔、`common/platform.sh` 的 `INTOVOID` 改成 `/dev/null`。应当只有这 8 项不通过，多出来的都要查：

- `basic/output_dir`、`basic/output_dir_collision`、`compression/golden`、`file-handling/directory-mirror`：官方 1.6.0 自己的问题，见 [zstd](zstd.md)。
- `decompression/pass-through`：用到 `zcat` 这个名字，换成 `zstdcat` 就通过。
- `file-stat/` 的 `compress-file-to-file`、`decompress-file-to-file`、`compress-file-to-dir-without-write-perm`：比对的是查文件属性的先后次序和 Unix 权限位，Windows 走另一条分支；最后一项还要求目录能去掉写权限。

官方的 `zstd.exe` 有 22 项不通过，多出来的主要是 `\r\n`。

Windows 上要在 `crates/dsh-cmds` 里运行 cargo：那里的 `.cargo/config.toml` 把 C 运行库编进程序，否则没装 VC++ 运行库的电脑上启动不了。
