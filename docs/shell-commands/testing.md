# 用官方测试验收自带命令

## 压缩命令

`gzip`、`zstd`、`xz` 要与 Linux 上的一致，所以除了 `crates/dsh-cmds/tests/`，改动它们或更新 `vendor/` 之后还要在 Linux 上跑各项目自己的测试。这些测试不放进仓库。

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

## bc

- 语言的公共部分由 `cargo test` 验收：`tests/howard-bc/` 是 Gavin Howard 的 bc 7.1.0 里适用的 22 组官方测试。没放进来的几组用到它独有的扩展（`abs`、`divmod`、`maxibase`、`strings` 等），或者期望与 GNU 不同（`sqrt(1)`、长数字不折行）。
- 改动解析或数值后，再与 GNU bc 逐条对比：同一段程序喂给两边，比较标准输出、标准错误（去掉 `adr=` 的数字）和退出码。Windows 上可以用 MSYS2 的 `bc` 包。`-l` 的函数要用随机参数、几种 `scale` 对比，应当逐位相同。

## hexdump

- `tests/hexdump.rs` 的预期结果取自 util-linux 2.42.4。加用例时像下面的 zip 那样先对着它跑，再加 `--skip unlike`。发行版带的可能旧一些，要自己编译：`./configure --disable-all-programs --enable-hexdump && make hexdump test_sysinfo`。
- 官方测试：在编译好的 util-linux 目录里，把 `hexdump` 换成改名为 `hexdump` 的 `dsh-cmds`，再运行 `tests/run.sh --force hexdump`，应当全部通过。

## xxd

更新 `vendor/xxd/` 或 `native/xxd/` 之后：

- 用几百种参数组合与同一版本的官方程序对比，比较输出、报错、退出码和写出的文件。Linux 上用 `cc -DUNIX xxd.c` 编一个，应当完全相同；Windows 上用 Git 带的 `xxd.exe`，只有打开目录时的那句报错不同。不要拿随机数据喂 `-r`，它会输出几十亿个零。
- Vim 的 `src/testdir/test_xxd.vim`：把 `$XXD` 设成链接到 `dsh-cmds` 的 `xxd`，用 `vim -es` 逐个调用里面的 `Test_` 函数。25 项里除了要截图的 `Test_xxd_color2`，都应当通过。

## rev、uuidgen、free、envsubst

- `tests/` 里同名文件的预期结果取自 util-linux 2.42.4、procps-ng 4.0.8、gettext 0.23.2。加用例时像下面的 zip 那样先对着原版跑，再加 `--skip unlike`；`rev` 要设 `LC_ALL=C.UTF-8`。
- `free` 的排版用固定的数字测，在 `src/cmds/free/tests.rs`。要在 Linux 上与原版对比，用 `unshare -m` 把准备好的文件挂到 `/proc/meminfo`，两边看到的数就一样。
- util-linux 的测试：`make rev uuidgen test_uuid_parser`，把 `rev`、`uuidgen` 换成改名的 `dsh-cmds`，运行 `tests/run.sh --force rev uuidgen`。
- procps 的测试：把编译好的 `src/free` 换成改名的 `dsh-cmds`，在 `testsuite/` 里运行 `runtest --tool free free.exp`，要装 `dejagnu`。

## tree

- `tests/tree.rs` 的预期结果取自 tree 2.3.2。加用例时像下面的 zip 那样先对着它跑，脚本里的程序换成 `tree`，再加 `--skip unlike`：名字以 `unlike` 开头的是有意不同的地方。发行版带的可能旧一些，要自己编译 2.3.2。
- 忽略规则与 git 对比：`tree -afi --noreport --gitignore -I .git .` 列出的文件应当与 `git ls-files -co --exclude-standard` 相同。

## unzip

- `tests/unzip.rs` 的预期结果取自 Ubuntu 26.04 的 unzip。加用例时像下面的 zip 那样先对着它跑，脚本的最后一行换成 `n=$1; shift; exec /usr/bin/$n "$@"`，并设 `LC_ALL=C.UTF-8`。应当只有三处不同：缺了开头的归档、从管道读、`?` 匹配中文。
- Debian 软件包里的 `debian/tests/SmokeTests.py`：把 `unzip`、`zipinfo` 链接到 `dsh-cmds`，放在 `PATH` 最前再跑。umask 是 022 时有两项失败，原版也一样。
- libarchive 的 `bsdunzip_test -p <unzip> -r <unzip/test>`：35 项里 9 项失败，原版是同样的 9 项加 `test_P_encryption`。它们测的是 `bsdunzip` 自己的约定。
- 改动落盘的部分（`place`、`disk`、`extract`）后，再查绝对路径、`../` 和穿过链接的归档，目标目录外面不能有新文件。

## zip

- `tests/zip.rs` 的预期结果取自 Linux 上的 zip 3.0。加用例时先对着它跑一遍：在 Linux 上编译好测试，把 `target/debug/dsh-cmds` 临时换成下面的脚本，再直接运行 `target` 里的测试程序。目录里的顺序和 [zip.md](./zip.md) 列出的差异会报失败，其余都应当通过。

  ```sh
  #!/bin/sh
  shift
  exec /usr/bin/zip "$@"
  ```

- 改动 `pack` 或 `tail`、更新 `zip` 库之后，用系统的 `unzip -tq` 检查这几种归档：加密的、写到管道的、从标准输入读的、`-fz`、`-Z bzip2`、超过 4 GB 的，以及由 zip 3.0 创建、我们改过的。
