# tree

以树形列出目录内容，替代 Windows 自带的 `tree.com`（两者参数完全不同）。行为对照 tree 2.1。

实测与 Linux 原版的差距见 [gaps.md](./gaps.md)。

代码：[`crates/dsh-cmds/src/cmds/treecmd.rs`](../../crates/dsh-cmds/src/cmds/treecmd.rs)

## 能力面

| 类别 | 参数 |
|---|---|
| 列目录 | -a 全部、-d 只目录、-L N 最大深度、-f 完整路径、-i 不画缩进线 |
| 过滤 | -P 只列匹配文件（目录保留）、-I 排除、--ignore-case 模式不区分大小写、--matchdirs 让 -P 也匹配目录名、`\|` 分隔多个模式、--gitignore 用根级 .gitignore、--gitfile 指定 ignore 文件 |
| 显示 | -F 类型标记、-s 字节大小、-h 人类可读、--si 十进制单位、-q 不可打印字符显示为 ?、-N 原样输出、-Q 双引号包裹 |
| 排序 | -r 反序、-U 不排序、--dirsfirst 目录优先、`--sort=name\|size\|time`、-t 按修改时间 |
| 结构 | -l 跟随目录符号链接（带环路检测）、--filelimit=N 条目过多不展开、--prune 剪掉过滤后为空的目录 |
| 大小 | --du 目录累计大小（隐含 -s，汇总行附总字节数） |
| 时间 | -D 打印修改时间（本地时区，默认 %b %e %H:%M）、--timefmt FORMAT 自定义 strftime 格式 |
| 线条 | -A / -S / --charset=ascii 切换 ASCII 线条 |
| 输出 | -o FILE 写入文件（相对路径从当前目录算）、--metafirst 元数据列前置、-C 强制彩色、-n 关闭彩色、--noreport 不打印汇总 |
| 其它 | -v 版本、--help 帮助 |

## 与参考实现的差异

| 项 | 本实现 | 参考 tree 2.1 |
|---|---|---|
| -A / -S | 都表示「用 ASCII 线条」 | -A 是 ANSI 画线补丁、-S 是线条集开关，语义不同 |
| 非打印字符 | 默认原样输出；-q 显示为 ?；-N 是同义空操作 | 默认打印 \ooo 转义，-N 才原样 |
| 符号链接 | 默认不跟随，显示 name -> target（与参考一致）；--du 不计入链接自身 | 相同 |
| -F 标记 | 目录 /、可执行 *、符号链接 @ | 还有 socket =、FIFO \|、doors > |
| -h 与 --si | -h 用 1024；--si 用 1000 | 相同 |

## 明确拒绝的参数（报错并说明原因）

| 参数 | 原因 |
|---|---|
| -p -u -g --inodes | 本平台没有 POSIX 权限位 / 所有者 / 组 / inode |
| -X -J -H -T -R | 结构化输出与递归 HTML 未实现 |
| -c | 状态变更时间（ctime）未实现 |
| -x | 跨文件系统判断在本平台无意义 |
| --device | 设备号在本平台不存在 |
| --info --infofile --fromfile --fromtabfile | .info 注释与文件输入未实现 |

## 设计要点

- 显式栈而非递归：walk() 用 Vec<Frame>，深目录不爆栈（与 tree-rs 同款做法）。
- 惰性 stat：只有 -s/-h/--du/-t 才取 metadata；Windows 上 DirEntry::file_type() 不产生额外系统调用。
- -P 只过滤文件，目录保留，否则子目录里的匹配项永远到不了（--matchdirs 才让目录参与）。
- 输出先写进内存缓冲，-o 时一次落盘，避免半截文件。
