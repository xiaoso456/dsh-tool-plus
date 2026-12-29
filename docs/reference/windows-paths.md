# Windows 路径方言与 shell 边界

对象：本插件的 `bash` 工具（基于 OMP 19.8.15 / `omp-shell` Bash 5.3 引擎与上游 `omp-vfs`）。
内置工具层同时提供 `/tmp` 到系统临时目录的映射（见 §4）。

这份文档回答一个问题：**同一条路径，为什么 `pwd`、`cygpath`、Git Bash、`cmd.exe` 给出的写法不一样，模型应该信哪一个、shell 应该接受哪一个。**

## 0. 一句话契约

**输入宽容，输出原生。**

- shell 接受 Windows 原生、Git Bash/MSYS（`/c/...`）与 WSL（`/mnt/c/...`）三种写法；
- shell 自己的 `pwd`、`command -v`、`realpath` 输出 Windows 原生路径；
- 不试图让每个外部程序、每个命令都输出同一种写法。

## 1. 语法：常见“绝对路径”写法

| 写法 | Windows 原生含义 | MSYS/WSL 含义 | 本 shell 行为 |
|---|---|---|---|
| `C:\x` | 绝对盘路径 | 原生路径 | 接受 |
| `C:/x` | 绝对盘路径（Win32 接受正斜杠） | 原生路径 | 接受 |
| `C:x` | **drive-relative**：该盘上次的当前目录 | 原生路径 | 不保证，见 §5 |
| `\x` | 当前盘根相对 | 原生路径 | 接受 |
| `/x` | 当前盘根下的 `x` | MSYS 虚拟根 | 按当前盘根处理（`/tmp` 除外） |
| `/c/x` | 当前盘根下的 `c\x` | `C:\x` | 按 MSYS 别名处理 |
| `/mnt/c/x` | 当前盘根下的 `mnt\c\x` | WSL 的 `C:\x` | 按 WSL 别名处理 |
| `/cygdrive/c/x` | 当前盘根下的 `cygdrive\c\x` | Cygwin 的 `C:\x` | **不支持**（随旧本地补丁 0003 退役） |
| `\\server\share` | UNC | 原生路径 | 接受 |
| `\\?\C:\x` | verbatim / 扩展长度 | 原生路径 | 文件操作通常接受；外部程序支持不一 |

关键歧义：**`/foo` 在 Windows 原生是“当前盘根 + foo”，在 MSYS 是虚拟根。** 本 shell 的选择是：

- 只把明确的盘符别名（`/c`、`/mnt/c`）翻译成盘根；
- 其余 `/foo` 保留 Windows 原生语义（当前盘根），唯一例外是 `/tmp`：shell 与内置工具都把它映射到系统临时目录（见 §4）。

## 2. 谁输出什么（本机实测）

| 生产者 | 输出 | 备注 |
|---|---|---|
| `pwd` / `$PWD` | `D:\code\...` | 原生，推荐作为默认展示 |
| `pwd -P` | `\\?\D:\code\...` | Rust `canonicalize` 的物理路径；`cd` 能接受，但很多工具不认 |
| `pwd -W` | 报错 | Git Bash 扩展，非 POSIX |
| `command -v where.exe` | `C:\WINDOWS\system32\where.exe` | 原生 |
| `realpath /c/Windows` | `C:\Windows` | 原生 |
| `cygpath -u 'C:\Windows'` | `/c/Windows` | 外部 Git Bash 工具，MSYS 风格 |
| `cygpath -w /c/Windows` | `C:\Windows` | 需要原生路径时用它 |
| `ls -d /c/Windows` | `/c/Windows` | 只是原样回显 operand，不是 canonicalize |
| 外部 Git Bash 的 `pwd -P` | `/d/code/...` | 子进程自己的方言，不代表内置 shell 的 `pwd` |
| `where.exe cmd.exe` | `C:\Windows\System32\cmd.exe` | 原生 |

结论：**不要跨生产者做字符串比较**。同一个目录，`pwd`、`pwd -P`、`cygpath -u`、Git Bash 子进程的 `pwd` 可以给出四种不同写法。

## 3. 谁接受什么

| 输入 | `cd` | 文件类 builtin / `test` | 外部命令 |
|---|---|---|---|
| `C:\...` | 是 | 是 | 是 |
| `C:/...` | 是 | 是 | 是 |
| `/c/...` | 是 | 是 | 是（实测 `/c/Windows/System32/where.exe` 可执行） |
| `/mnt/c/...` | 是 | 是 | 是 |
| `/cygdrive/c/...` | 否 | 否 | 否（请用 `cygpath -w` 或原生路径） |
| `pwd -P` 的 `\\?\...` | 是 | 是 | 取决于程序 |
| `C:foo` | 不保证 | 不保证 | 不保证 |

## 4. `/tmp`：shell 与内置工具统一映射

`/tmp` 是唯一被单独改写的 `/` 根。`omp-shell` 与插件内置工具（read/write/edit/grep/glob/ast_edit/ast_grep、安全 `rm`，以及 bash 的 `cwd` 和前导 `cd`）走同一套规则（命令中间的 `cd` 见 §6），避免 `bash` 写 `%TEMP%`、read 却去 `C:\tmp` 找。

临时目录的取值顺序与 Rust `env::temp_dir()` 一致：`TMP` → `TEMP` → 操作系统默认。只有字面小写 `/tmp` 根会映射，且先按 POSIX 语义折叠 `.`/`..`：

| 输入 | 结果 |
|---|---|
| `/tmp` | 系统临时目录 |
| `/tmp/a/b` | `<临时目录>\a\b` |
| `/tmp/../tmp/x` | `<临时目录>\x` |
| `/tmp/..` | 不映射，按当前盘根解析 |
| `C:\tmp`、`C:/tmp`、`D:\tmp` | 原样不动 |
| `\tmp`、`//tmp`、`//server/share/tmp` | 原样不动 |
| `/tmpfoo`、`/TMP`、`///tmp` | 原样不动 |

非 Windows 零改动。Node 这边统一用 `src/tools/shared/windows-path-alias.ts` 转换盘符别名和 `/tmp`，文件工具和安全 `rm` 都走它；其中的盘符规则（`windows-drive-alias.ts`）工具卡片也用。`C:\tmp` 是真实目录时不会被 `/tmp` 别名遮蔽；要访问它请直接写原生路径。

## 5. 明确不支持 / 例外

| 项 | 状态 | 原因 / 替代 |
|---|---|---|
| `/cygdrive/c/...` | 不支持 | 上游 `omp-shell` 仅支持原生、`/c/...`、`/mnt/c/...`；请改用原生路径或 `cygpath -w` |
| `pwd -W` | 不支持 | Git Bash 扩展，不是 POSIX；用 `pwd` 或 `cygpath -w` |
| `pwd -P` 改输出 `C:\...` | 不改 | `-P` 是物理路径，`\\?\` 是真实结果；展示用 `pwd` |
| `cygpath` 输出统一 | 不做 | 外部程序；shell 接受它的 `/c/...` 输出即可 |
| 外部程序参数自动转换 | 不做 | 参数级转换会误伤；原生程序请传原生路径 |
| 完整 MSYS：`/usr`、`/bin`、`/dev`、mount 表 | 不做 | 内置 shell 不是完整 MSYS runtime |
| `C:foo` drive-relative | 不保证 | 依赖进程/盘的“当前目录”，和 shell 逻辑 cwd 不是一回事 |
| `PATH="目录:$PATH"` | 不支持 | Windows 上 PATH 用分号分隔，写成 `PATH="目录;$PATH"`；用冒号时新目录不生效，也不报错 |
| `grep -r` 输出的 `d\f1` 直接接 `xargs` | 不支持 | 上游的内建 `grep` 输出反斜杠，`xargs` 会把它吃掉；用 `rg -l`，或 `grep -rlZ … \| xargs -0` |
| `$_` | 不支持 | 上游没有实现；`mkdir x && cd $_` 会跳到用户主目录 |
| `/dev/zero`、`/dev/urandom` | 不支持 | 只有 `/dev/null` 可用 |
| `/tmp` 之外的 `/foo` | 当前盘根 | 只有字面 `/tmp` 映射到系统临时目录；访问盘根 `\tmp` 请写 `C:\tmp` 或 `C:/tmp` |

## 6. 临时方案：`cd /tmp`、`cmd //c` 和 `curl -o /dev/null`

**三处都是临时方案，等上游处理后就删。** 都写在内置的默认初始化脚本里（`src/tools/bash/init-script.ts` 的 `DEFAULT_INIT_SCRIPT`），只在 Windows 上生效，用户在设置页能看到、能改。

上游的缺口（截至 19.8.15 都还在）：

- **`cd`、`pushd` 不认 `/tmp`**：只转换盘符别名，其他内建命令都认。`cd /tmp/x` 因此报目录不存在；写成 `cd /tmp/x; rm -rf *` 时，后面的命令会在原目录里执行。
- **双斜杠原样传给 Windows 程序**：在 Git Bash 里，`cmd //c dir`、`taskkill //F` 会先变成单斜杠，模型习惯这么写。内置 shell 不转换，`cmd` 只打开一个提示符，`taskkill` 报参数错误。
- **`/dev/null` 原样传给 Windows 程序**：`curl -o /dev/null` 去找当前盘的 `\dev\null`，请求成功也返回 23，`&&` 后面的命令不再执行；盘上有 `dev` 目录时会写出真文件。

现在的做法：给 `cd`、`pushd`、`cmd`、`taskkill`、`tasklist`、`curl` 各定义一个函数，改好参数再交给原命令。

- **`/tmp`**：临时目录由宿主通过 `TOOL_PLUS_TMP` 传入。含 `..` 的路径不处理。
- **双斜杠**：只在第一个参数就是双斜杠时转换，所以 `cmd /c echo //x` 不受影响；`//server/share` 这类网络路径也不动。不要往名单里加没见过模型写错的程序。
- **`/dev/null`**：只给 `curl` 转换，把单独的 `/dev/null` 和 `-o/dev/null`、`-so/dev/null` 换成 `NUL`。2026-12-29 统计 45 天的会话，把 `/dev/null` 当参数传的几乎都是 `curl`。
- **管不到的地方**：`bash -c`、用文件运行的脚本、`xargs`、`cmd.exe //c` 这种带扩展名的写法。
- **副作用**：这几个名字在 shell 里成了函数，`command -v cmd` 输出 `cmd` 而不是路径；要路径用 `which cmd`。
- **用户优先**：用户在 rc、初始化脚本或命令面板里定义的同名命令会盖过它。
- **拿不到的情况**：用户保存过自己的脚本，或关掉了初始化脚本。默认脚本的更新不会合并进用户的副本。
- **怎么删**：升级上游后，从默认脚本删掉对应那段，再跑 `tests/unit/shell-setup.spec.ts` 里 `the built-in init script` 那组测试；仍然通过，就说明不再需要。

## 7. 给模型的规则

1. **路径展开一律加引号**：`cd "$p"`，不要 `cd $p`，也不要直接把 `pwd` 的 `D:\...` 原样敲进命令。
2. **输入可以是多种方言，输出以原生为主**；不要假设 `pwd` 和 `cygpath` 给同一个字符串。
3. 需要原生路径时：
   ```sh
   p=$(cygpath -w "$p")
   p=$(realpath "$p")
   ```
4. 不要用 `pwd -W`；需要当前目录就直接 `pwd`。
5. `pwd -P` 的 `\\?\` 只适合直接喂文件 API，不适合展示、拼接或做字符串比较。
6. 看到 `/c/...`、`/mnt/c/...` 可以直接交给本 shell 的 `cd`/文件操作/外部命令；传给原生外部程序做参数时，优先转成 `C:\...`。
7. `ls -d /c/...` 的输出只是回显，不是 canonicalize；不要把它当成解析结果。
