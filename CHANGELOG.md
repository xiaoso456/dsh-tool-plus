# Changelog

本文件记录 `@xiaoso/dsh-tool-plus` 的版本更新。（`@xiaoso/dsh-tool-plus-presets` 已于 2026-09-20 退役，不再发新版。）

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [未发布]

### Added

- **设置页可以检测文件打开延迟**：在「全局」页签的「系统性能检测」里。搜索大量文件时，时间主要花在逐个打开文件上，杀毒软件的实时检测可能让它慢上百倍，而界面上看不出原因。点一下就能测出是不是这个问题，并说明怎么处理。
- **`cmd &` 留在后台的命令会变成 DSH 作业**：以前命令一返回，它们之后打印的内容就丢了，模型也没有办法停掉它们。现在每个都有自己的作业号，可以看输出、可以停止，跑完会自己通知模型；加了 `nohup` 或 `disown` 也一样。会话结束时一并停止（以前会留到 DSH 退出）。DSH 最多同时跑 10 个作业，超出的照常运行，但没有作业号。
- **`bash` 可以盯住后台输出**：模型用 `notify` 给一个正则，命令转入后台后，匹配到的行会马上送到，不用等命令结束；会话空闲时会被叫醒。`cmd &` 留下的命令也一样。匹配得太频繁会自动停止通知，命令照常运行。
- **`read` 能把 PDF 的一页读成图片**：写 `doc.pdf:page3.png`。扫描版 PDF 读不出文字时，结果末尾会提示这个写法。
- **`glob` 支持 `!` 排除**，写法和 `grep` 一样，例如 `src/**/*.ts;!**/*.test.ts`。以前会把 `!` 开头的条目当成路径，要排除的文件照样列出来。

### Changed

- **需要 DSH 0.4**：支持范围改为 `>=0.4.0-0 <0.5.0-0`，不再支持 0.3.x。还在用 DSH 0.3.x 的话，请留在 `0.4.0-beta.7`。
- **两个 Tool Plus 预设跟随 DSH 0.4 的官方预设**：加入「进度更新」，去掉 DSH 已经删除的 `workflow` 工具，子代理工具不变。自己改过预设的，在 设置 → Tool Plus → 全局 → 预设 里点「更新」。
- **压缩的触发位置**：
  - 选「跟随预设」时，按 DSH 0.4 的新规则触发：窗口的 90%，并至少留出 32,768 token。以前是 80%，还要再减去回答长度，100 万窗口的 DeepSeek 因此从约 72.7 万推迟到约 94.4 万。
  - 按 token 数或百分比触发时，不再因为模型的回答长度而提前。DSH 0.4 会在快放不下时自动缩短回答，不需要提前留。
- **前台命令不再出现在作业列表里**：DSH 0.4 的做法是等命令转入后台才列出来，这里保持一致。
- **「最大超时」（原「最大超时上限」）现在对所有命令都有效**：以前 `timeout: 0` 和 `cmd &` 留在后台的命令不受它限制。默认值从 1 小时改为 0，也就是不限制，模型可以给命令超过 1 小时的时间；自己填过的值不变。模型给命令指定了 `timeout` 时，`cmd &` 留下的命令也按这个时间停止。
- **内核升级到 Oh My Pi 19.8.14**：
  - 命令一开头就写 `trap … EXIT` 时，清理动作不再抢先执行。
  - `sloppy` 编辑模式的模糊匹配只容忍空白和标点的差别，认不出的 `@@:` 标记会报错。默认的 `replace` 模式不变。
  - 压缩时，读文件末尾（`:-60`）的旧结果也能被后来的整篇读取替代。
- **命令输出精简能处理更长的输出**：上限从 512 KB 提高到 4 MB，与上游一致。以前超过 512 KB 就不精简。
- **设置页的每个分组都能收起**：点标题展开或收起，切换页签后仍然记得。收起时标题旁会显示改了几项；里面有要处理的问题时会自动展开。「原生组件」默认收起。
- **命令面板重新排版**：「系统同名」会标明现在有没有生效、保存后会不会生效，改过的命令在列表里直接写出用的是哪个。「保存」移到选项旁边，有改动才出现；调试可以写整句命令，例如 `echo '2^32' | bc`，不用再另外填 stdin；对比系统版时左右各一栏，只把这条命令换成系统的。原来的「解析链」和上面两行重复，已去掉；想看某个名字的全部来源，在「Shell 环境」里运行 `type -a 名字`。
- **工具卡片重做了一遍**，标准和 PTC 预设都生效：
  - PTC 程序里的读取、编辑、搜索、写入现在和单独调用时一样，有代码高亮、差异对比和分组结果，不再只是一段纯文本。
  - 读图后，收起的卡片上就有小图。点小图、大图或文件名都会在侧边栏打开原图，不再另外弹窗。
  - `ast_edit` 的预览改成红绿差异对比。
  - 命令和搜索词用等宽字体，和前面的说明文字分得开。「查看」改叫「查看轨迹」，紧跟在标题后面，展开的卡片底部不再留空。
  - 路径统一用 `/`，工作区内用相对路径，用户目录写成 `~`；太窄时先省略目录，文件名始终看得到。
  - 收起一轮对话时卡片跟着收起，运行中的动画也和 DSH 自带的卡片一致。

- **`bash` 告诉模型的话跟上游 19.6 保持一致**：耗时写成 `[took 6.02s]`，不到 1 秒不写；转后台的提示改成 `[backgrounded as job …, deadline 120s total; result arrives as follow-up; never poll]`，写明超时时间。
- **`cmd //c`、`taskkill //F`、`tasklist //FI` 的双斜杠处理移到默认的初始化脚本里**，可以在 设置 → Tool Plus → Bash 里查看、修改或删除。保存过自己的初始化脚本、或关掉了初始化脚本的话，这项处理不再生效；要用的话点「恢复默认」，或从默认脚本里复制那一段。

### Fixed

- **没有扩展名的 PDF 链接能读了**：例如 `https://arxiv.org/pdf/…`，以前报 `Unsupported format: .bin`。
- **读网页时，行号从正文第一行算起**：以前 `:2-3` 会把我们加在前面的 `URL:`、`Method:` 几行也算进去，读到的不是正文。没有取到内容时会写明原因；地址本身以 `:数字` 结尾时也能读到。
- **读 SQLite**：超过 2^53 的整数不再报错，每一位都准确；`?q=` 和 `?where=` 里的 `+` 不再变成空格。
- **`grep` 的正则写错时会说明**：这时会改按普通文字搜索，以前不说，看起来就像没有匹配。
- **一次读几段时，没读完会说明**：`big.txt:1-2,10-` 只读到第 309 行就停，以前没有提示。
- **路径列表里不存在的项不再被拆开**：`src;notes/ a.ts` 里的 `notes/ a.ts` 不存在时，以前会改去搜 `notes/` 和 `a.ts`，`ast_edit` 也一样。
- **读 Office 文档和电子书**：PPT 的备注不再挂到别的幻灯片下面；一些程序导出的 `.xlsx`、`.pptx`、`.epub` 不再读成空的。
- **Windows 上 `cd /tmp/x`、`pushd /tmp/x` 写在命令的任何位置都有效了**：以前只有写在开头才行，写在中间会报目录不存在，后面的命令就在原目录里执行。同样写在默认的初始化脚本里。
- **命令转后台时，PTC 程序不再报错中断**：以前结果里没有 `output`，程序读 `r.output.text` 就报 `Cannot read properties of undefined`，作业号也跟着丢了。现在里面有转后台前已经打印的内容和作业号；标准预设也会给出已打印的内容。
- **命令面板的几处小问题**：「重新探测」失败时会写明原因，不再像成功了一样；没有真的复制成功时不再显示「已复制」；`[` 也能对比系统版、换成别的程序了，以前会报命令名不合法。
- **窄屏时 `ast_edit` 卡片的「预览」不再被切成半个字**。
- **命令失败能一眼看出来了**：退出码不是 0、被信号终止、超时或取消时，收起的 `bash` 卡片会带上标记。以前退出码非 0 的卡片看起来和成功的一样。
- **失败的卡片仍然写明是哪个文件**：以前整行都换成报错。编辑失败时文件还能直接点开。
- **`~/a.png`、`/tmp/a.png`、`/c/x/a.png` 这类写法的链接能打开了**：以前会打开一个不存在的地址。目录在侧边栏里没有内容可看，不再显示成链接。
- **Windows 上 `edit` 能用 `/d/x`、`/mnt/d/x` 这类写法了**：以前 `read`、`write` 都认，只有 `edit` 报文件不存在。`apply_patch`、`hashline`、`sloppy` 三种模式也认 `/tmp/x` 了。

- **安全 `rm` 的几处行为改成和 Linux 一致**：
  - Windows 上能删 `/tmp/x` 了。以前报文件不存在，加 `-f` 时不报错但也没删；当前盘的 `\tmp` 下刚好有同名文件时还会删错。
  - `rm -d` 只删空目录，以前会把有内容的目录整个移进回收站。
  - `rm a.txt/` 会报“不是目录”，不再删掉文件。
  - `rm -f` 后面没有文件时不再报错。

## [0.4.0-beta.7] - 2026-12-25

> 测试版：修复安全 `rm` 会多删文件的问题，建议尽快升级。大量改动、慢的 SQLite 查询、命令面板和大代码文件不再卡住界面，搜索工具可以同时进行。

### Fixed

- **安全 `rm` 不再多删文件**：路径里带 `[ ]` 或 `{ }` 时会被当成通配符再展开一次，例如 `rm -rf "app/[id]"` 明明加了引号，还是会连带删掉 `app/i`、`app/d`。以前的版本都受影响，被误删的可以从回收站还原。一次列出上千个文件时也更快。
- **一次改很多处不再卡住界面**：`edit` 用 `replace_all` 改上千处时，生成对话卡片会占住整个 DSH，4,000 处要卡 17 秒。现在几乎不占时间，卡片内容不变。
- **慢的 SQLite 查询不再卡住整个 DSH**：查询改在单独的进程里跑，随时可以取消，超过 60 秒自动停止。以前一条没写好的关联查询会让所有会话和取消按钮都没反应。同时修好两处：翻下一页时保留过滤和排序条件；看表时显示生成列。超过 5 万行的表，剩余行数改为显示“至少多少行”，与上游一致。
- **打开命令面板、读大的代码文件时不再卡顿**：命令面板以前要卡 1.6～3 秒；一两 MB 的代码文件要卡近 1 秒，现在约 0.1 秒。命令面板还能认出微软商店安装的程序，例如 `pwsh`。
- **`grep`、`glob`、`ast_grep` 可以同时进行**：模型一次发出几个搜索时，以前会一个接一个排队，现在和官方工具一样并行。
- **Windows 上 `cmd //c`、`taskkill //F` 能执行了**：模型常按 Git Bash 的习惯写双斜杠，以前 `cmd` 只弹出提示符、不执行命令。这是临时方案，等上游支持后移除，见 `docs/reference/windows-paths.md`。
- **中文长输出被截断时不再混进别处的字符**：开头部分的末尾偶尔会多出一两个后文的字符。
- **命令面板里把 `cmd` 从自己的程序改回「系统」后能正常使用**：以前会提示找不到指定的路径。
- **`read` 不再被超长行带偏**：压缩过的 JS 这类一行几百 KB 的文件，以前会一次返回约 150 KB，还提示从同一行继续读。现在和上游一样先截断再计算页面大小，并告诉模型怎样单独读那一行；JSON 查询结果只有一行超长内容时，也不再返回空白。
- **设置页切换页签时不再有重影**：以前旧页面会和新页面叠在一起淡出。现在新内容跟着页签下划线的方向滑入。
- **临时目录不再越积越多**：宿主被强行关掉时，Shell 启动脚本会留在临时目录里，以前没人清理。现在每次启动会删掉一天以上没用过的；目录也从和 omp 共用的 `omp-shell-snapshots` 换成插件自己的 `dsh-tool-plus-snapshots`，不会误删 omp 的文件。
- **被截断的行不算“已读过”**：打开「已见行守卫」后，模型不能凭截断的内容改写整行。

### Changed

- **设置页的「OMP 原生引擎」改为「原生组件」**：除了原生引擎，也检测 Linux 命令包（`@xiaoso/dsh-tool-plus-cmds`）和 Windows 上防止闪出终端窗口的组件（`@xiaoso/win32-hidden-console`）。这两个包没装上时以前没有任何提示，现在会写明原因和处理办法。
- **`read` 一页最多 50 KB**：以前按行数放宽，默认可到约 150 KB。超出的部分照提示接着读，与上游一致。

## [0.4.0-beta.6] - 2026-12-25

> 测试版：长命令默认 90 秒才转后台，修复 `hexdump` 选项和数字连写时报错。README 补上了对话压缩的说明。

### Changed

- **长命令转后台的默认时间从 60 秒改为 90 秒**：不少命令只差几十秒就能跑完，少转一次后台。自己设过「自动后台阈值」的不受影响。

### Fixed

- **`hexdump` 的选项可以和数字连写**：`hexdump -C -n16 文件` 以前会把 `-n16` 当成文件名，报“找不到文件”。`hexdump`、`hd`、`rev` 的选项写错时，现在也会直接说选项无效。（`@xiaoso/dsh-tool-plus-cmds` 0.1.1）

## [0.4.0-beta.5] - 2026-12-24

> 测试版：预设设置大幅简化，其他预设也能一键换成本插件的工具；文件改动按文件排队，多个会话同时改同一个文件不再互相覆盖；`ast_edit` 改为先预览、确认后才写入。DSH 的权限模式对本插件不再有作用，升级前请看下面的「Changed」。

### Added

- **其他预设也能用本插件的工具**：设置 → Tool Plus → 全局 新增一组开关，列出别的插件带来的和你自己写的、带官方工具的预设。打开后命令、文件、搜索工具和压缩换成本插件的，其余不变；关掉就恢复原样，你自己的改动会保留。
- **压缩请求失败会自动重试**：断网、限流或服务器出错时，交接文档和独立摘要会先再试几次，用完才换下一个方法。次数在 设置 → Tool Plus → 压缩 → 高级设置 里改，默认 5 次，填 0 关闭。
- **原预设升级后会提示**：打开过开关的预设，原来的那份有更新时会出现「更新」和「查看差异」。

### Changed

- **预设设置大幅简化**：每个预设一行，正常时只显示状态，需要处理时才出现一个按钮。原来的「跟随官方」「最小更新」「对齐模板」「恢复随包」合并成「更新」和「修复」，「对比模板」下拉已去掉。
- **不再改动 DSH 内置的预设**：标准、PTC、极简等模式不会出现在列表里。旧版本换过的会留着一个开关，关掉就恢复原样。
- 更新会覆盖你的改动时，每次都先备份当时的配置，不再只保留第一份。
- **文件只用原始写入**：`write` 和 `edit` 不再经过 DSH 的写入通道，设置里的「写入通道」已去掉，以前选过的值会被忽略。小文件写得更快，但写到一半时程序崩溃，文件可能不完整。
- **DSH 的权限模式对本插件不再有任何作用**：「仅可查看」和「工作区内修改」以前只拦得住 `write` 和 `edit`，`bash` 一直不受限制。现在都不拦，README 页首已写明。
- **去掉「实验性」页签**：里面只剩「写入重试」，已移到「Write & Edit」页签，改过的值照常生效。
- **`ast_edit` 先预览，确认后才写入**，和上游 Oh My Pi 一致：模型看过预览后调用 `ast_edit_apply` 写入，或用 `ast_edit_discard` 放弃；没处理完之前不能做别的，一直不理就自动放弃，文件不变。以前会直接写入，在 Markdown 里可能把不相干的整行换掉，现在这类改动会先出现在预览里。
- 改完预设会提示：已打开的会话要重启 DSH 后才会换上新预设。

### Fixed

- **多个会话或子代理同时改同一个文件，不再互相覆盖**：以前两边都显示成功，但先写的那份会悄悄丢掉。现在 `write`、`edit`、`ast_edit` 对同一个文件排队进行，不同文件仍然同时进行。`bash` 命令、编辑器和另一个 DSH 进程的改动管不到。
- 别的会话正在改同一批文件时，`ast_edit` 不再误报没有可替换的内容。
- **同时往一个压缩包里写文件，不再丢掉其中一些**，两个 DSH 进程同时写也一样。macOS 和 Linux 上会在压缩包旁边留下一个 `.lock` 文件，可以删除。
- 改写压缩包等文件时，如果文件正被其他程序占用，现在也会按「写入重试」的设置再试。
- 预设里的官方工具放在分组里，或者改过行名时，以前会误报「已接入本插件工具」，现在能认出来并替换。
- 预设还在用官方压缩时，点「修复」只换压缩，不再丢掉你的其他改动。
- 去掉「旧版预设目录可以安全删除」的提示：里面可能有你自己写的预设。

## [0.4.0-beta.4] - 2026-12-24

> 测试版：新增可选的对话压缩，统一设置页和命令面板的样式；重构与上游 Oh My Pi 的对接层，网页读取换成原生引擎，并修复一批 `bash`、`read`、`grep` 与预设的问题。已有设置无需改动。

### Added

- **对话压缩**：设置里新增「压缩」页签，可以用 Oh My Pi 的压缩代替 DSH 官方压缩。默认关闭，只作用于本插件的两个预设。
  - 三种方法按顺序尝试，前一个失败就用下一个：交接文档（`handoff`）、独立摘要（`soft`）、移出旧输出（`shake`）。顺序可调，也可以单独关掉。
  - 默认在上下文超过 420,000 token 时触发，窗口较小时约为窗口的 85%；也可以改成按百分比，或跟随预设。
  - 快到触发位置时在后台先写好摘要，到点直接换上，对话不用停下来等。
  - 同一个文件读过多次时，只保留最新一次的内容，不用等到压缩。
  - 被移走的工具输出存在宿主的临时输出目录，对话里留着路径。
  - 如果你在配置里改过这两个预设，需要到「预设」里点一次「跟随官方」才能接上，压缩页会提示。细节见 [对话压缩](docs/reference/compaction.md)。
- **`grep` 支持排除项**：`path` 里加上 `!src/gen` 或 `!**/*.min.js` 即可排除（多项用 `;` 隔开，如 `src;!src/gen`）。没有结果时会说明是否有命中被 `.gitignore` 挡住，或落在二进制文件里。
- **`read` 接受别家工具的范围参数**：模型误传 `offset`/`limit`、`start_line`/`end_line` 等参数时会自动换算成行范围，互相矛盾时明确报错。以前这些参数会被静默忽略，读到的是错误的行。
- **重复读取提示**：同一读取连续三次内容不变时，会提示模型不必再读。
- **`glob` 接受 `pattern` 参数**：模型常把通配符写在 `pattern` 里，现在会与 `path` 合并处理；其他不认识的参数会明确报错。以前会被静默忽略，返回整个目录。

### Changed

- **网页读取改用 `@oh-my-pi/pi-natives` 的原生读取器**：正文提取和各站点的专门处理都由它完成，不再维护自带的 78 个站点抓取器。
- **「网页读取方式」只剩 `auto`、`parallel`、`jina`、`browser`**：`native`、`trafilatura`、`lynx` 已移除，旧配置里的这些值按 `auto` 处理。
- **网页的 `:raw` 输出不再带头部信息**，行号就是原文自己的行号。
- **设置页签合并**：Grep、Glob、Ast Grep、Ast Edit 合成一个「搜索」页签，页签不再超出弹窗；窗口很窄时页签条可以横向滚动。设置项本身没变。
- **设置页更紧凑**：每项的说明收成一行，放不下时悬停看全文；行距、字号、开关和输入框都收小，一屏能看到的设置接近原来的两倍。暗色主题下的卡片和边框改淡，不再发灰。
- **设置页、命令面板和各个弹窗统一了样式**：按钮、输入框、下拉、选中状态和提示都改用同一套外观，跟 DSH 自己的设置页一致；去掉方框里再套方框的地方。需要确认的操作改为在原位置提问，不再另弹小窗。
- **命令面板精简**：同一条信息不再重复出现几次，「当前生效」和「保存后」直接写在选项下面。
- **设置页说明重写**：「代码摘要」一组的名称和说明与实际行为不符，现已改正；模糊匹配、`glob` 隐藏文件与条数的说明也一并更正。
- **安装体积变小**：插件主体从约 11 MB 降到约 1.5 MB，并去掉六个运行时依赖。

### Removed

- **「渲染 Markdown」设置**：它从来没有实际效果，已移除；配置里留着这个键也不影响加载。

### Fixed

**设置页**

- 「抓取超时」填大于 30 的值现在会生效（最多 45 秒），以前只能调短。
- 初始化脚本修好以后，设置页不再一直显示旧报错，也不再混入其他宿主或配置目录的报错。
- 命令面板里给命令换了版本后，这条命令仍留在原来的分类里，「恢复默认」随时可用。以前保存后它会从当前列表消失，自带命令还会被说成「没有内置实现」。
- 命令面板的终端区域在浅色主题下恢复清晰可读。
- 命令面板的「Shell 环境」页里，管道沙箱不再被挤成一条线；看完返回后命令列表显示完整。
- 「跟随官方」等操作的确认框和说明不再超出设置弹窗。
- 命令面板在 Windows 上用回等宽字体，不再显示成宋体。
- 首次打开设置页后切换页签，保存栏不再横向跳动；「Shell 初始化」只出现在「行为」页，不再重复出现在「输出」页。
- 关闭「URL 抓取」后，网页读取方式和浏览器渲染两项会一起收起。

**bash**

- 关闭安全 `rm` 或 shell 快照后立即生效，不用再重启宿主。
- 默认 shell 不是 bash 时（例如 macOS 的 zsh），初始化脚本、命令覆盖和安全 `rm` 现在同样生效。
- 命令面板会按初始化脚本和其他 shell 设置来解析命令，与 `bash` 工具实际执行的一致；对 OMP 自带的命令选择「系统版本」现在真的会用系统里的程序。
- 安全 `rm` 的状态检测改为检查 `bash` 工具自己的 shell，不再检查外部的 Git Bash。
- 命令转到后台后，安全 `rm` 未能启用的提示不再丢失。
- 超时说明不再重复显示两遍。

**read 与网页**

- **内网和本机地址不再发给第三方读取服务**，公网地址跳转到内网时也一样。
- 并行读取多个文件时，各自的冲突编号和 `hashline` 标签不再互相覆盖。以前会导致冲突解决写进另一个文件，或 `edit` 报 `hash is not from this session`。
- 上下文行过长时，不再把请求的行挤掉；`:raw` 不再多算一行。

**grep、write 与预设**

- 同时搜索多个目标时，`dir/*.ts` 不再搜进子目录；搜索的网址抓取失败时会报错，不再显示为没有结果。
- `write` 不再把 `local:a.md` 这类内部地址写到会话目录之外。
- 预设「对齐」遇到读不出来的模板时会报失败并说明原因，不再显示「已经一致」。

### 已知限制

- **`edit` 对中文弯引号的容错变弱**：从 0.4.0-beta.0 起，所有模式都用上游的原生引擎。文件里是 `“”` 而模型写成 `""` 时，很短的行可能匹配不上，需要按原文的引号重试；较长的行不受影响。

[对比 0.4.0-beta.3](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.4.0-beta.3...tool-plus-v0.4.0-beta.4)

## [0.4.0-beta.3] - 2026-12-21

> 测试版：修复 PTC 子调用里 `read` 图片卡被通用卡替代的问题。

### Fixed

- **PTC 子调用里的 `read` 图片卡**：在 `run_code` 等程序调用的子调用中读图时，不再降级成只有文字的通用卡，现在会显示缩略图并可点击打开原图灯箱。文字 `read` 子调用与根调用的行为不变。

[对比 0.4.0-beta.2](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.4.0-beta.2...tool-plus-v0.4.0-beta.3)

## [0.4.0-beta.2] - 2026-12-19

> 测试版：补齐 Shell 命令调试器终端化改版，并同步更新 README 与宣传图。

### Changed

- **Shell 命令调试器**：改为终端式界面。顶部显示当前生效命令，可展开完整解析链并标出被遮蔽的程序；输入框支持参数与 Enter 试跑，提供常用命令示例、可折叠的 stdin 编辑器，以及保留与系统 PATH 同名命令的 A/B 输出对照。结果区显示退出码、耗时、超时/截断标记，并支持复制输出。
- **bash 函数解析**：`type -a` 输出中的多行 bash 函数定义聚合为单条解析步骤，函数体收入详情，不再拆成多条。
- **README 与宣传图**：README 更新 dsh/Node 版本要求与 Git Bash 示例，删除旧版本提示；宣传图内核口径改为 Oh My Pi (`omp-shell`)，语法兼容说明改为「兼容大部分 Bash 5.3 语法」。

[对比 0.4.0-beta.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.4.0-beta.1...tool-plus-v0.4.0-beta.2)

## [0.4.0-beta.1] - 2026-12-18

> 测试版：补齐 Windows 隐藏控制台 helper，修复首次 bash 闪窗；命令面板升级为 Shell 命令调试器。

### Added

- **Windows 隐藏控制台 helper**：新增独立可选包 `@xiaoso/win32-hidden-console@0.1.0`（Windows x64/arm64），根包通过 `optionalDependencies` 引入。它给无控制台的 GUI 宿主提供隐藏控制台，使 OMP 首次执行 `where git` 等命令时不再闪出终端窗口。Windows 11 24H2+ 用 `AllocConsoleWithOptions(ALLOC_CONSOLE_MODE_NO_WINDOW)`，旧系统用隐藏的 `cmd.exe` 捐赠者 + `AttachConsole`，最后才退回 `AllocConsole` + `SW_HIDE`；加载失败时静默降级。
- **Shell 命令调试器**：命令面板升级为 Shell 命令调试器，展示命令解析链路（当前生效、被遮蔽、实际命中、版本输出），支持输入参数和 stdin 运行命令、10 秒超时与 64KB 输出截断，并可与系统 PATH 上的同名命令对比输出。
- **`omp-shell` 运行环境视图**：实时查看生效的 `$PATH` 顺序、`commands.json` 覆写规则、初始化与快照状态、`PI_DISABLE_*` 禁用开关，并提供管道沙箱执行整句 bash 命令。

### Fixed

- **桌面端首次 bash 闪窗**：补齐隐藏控制台后，无控制台的 Windows GUI 宿主首次创建 OMP Shell 时不再弹出 `WindowsTerminal` / `where` 控制台窗口。
- **`bunSpawn` 转发 `windowsHide`**：默认 `true`，与 Bun 语义一致，避免通过 Bun 运行库启动的子进程弹出窗口。
- **命令目录扫描与面板状态**：恢复实时 `omp-shell` 命令扫描，区分 bash 内置、OMP 内置、系统 PATH、函数与别名；修正命令来源标识与内置/系统模式的切换、重置逻辑，并更新原生引擎状态文案。
- **命令面板样式热更新**：已存在的插件样式标签会就地更新，命令面板打开时样式改动无需重启即可生效。

[对比 0.4.0-beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.4.0-beta.0...tool-plus-v0.4.0-beta.1)

## [0.4.0-beta.0] - 2026-12-15

> 测试版：内核升级到官方 `@oh-my-pi/pi-natives@19.6.0`，统一 5 种 `edit` 模式（新增 `sloppy`），拆出独立跨平台 Rust CLI 包 `@xiaoso/dsh-tool-plus-cmds@0.1.0`，并修复工具卡片降级与空文件渲染问题。

### Changed

- **上游内核与原生绑定升到 `19.6.0`**：同步更新 `@oh-my-pi/pi-natives`、`pi-agent-core`、`pi-ai`、`pi-tui`、`pi-utils`、`omptype`、`pi-catalog` 与各平台原生包至 `19.6.0`。
- **统一 5 种 `edit` 模式到原生 Rust `EditSession`**：`replace`、`patch`、`apply_patch`、`hashline`、`sloppy` 全部走统一原生执行链路，移除旧版 18.x TS 兜底引擎。
- **提示词与设置页对齐**：修正 `apply_patch` 提示词里的工具名引用为 `edit`，对齐 `glob` 上限说明与预设标签。
- **独立跨平台 `@xiaoso/dsh-tool-plus-cmds@0.1.0`**：将兜底命令集合拆出为单一跨平台 npm 包（内置 6 平台二进制，零 `postinstall`），通过 `optionalDependencies` 引入。

### Fixed

- **输入信封模式 `edit` 的卡片降级与链接**：`apply_patch`、`sloppy`、`hashline` 在运行中、失败或降级模式下不再显示原始协议头（如 `*** Begin Patch`），改为提取目标文件路径并支持单文件点击跳转。
- **`write` 写入空文件时的卡片渲染**：`content: ""` 不再被误判为空参数而退回通用卡片，正常展示 `0 行` 预览卡片。

[对比 0.3.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.3.1...tool-plus-v0.4.0-beta.0)

## [0.3.1] - 2026-12-13

> 正式版：跟随 dsh 0.3.0-rc.1 适配，本版只支持 dsh 0.3.x 线。

### Changed

- **宿主依赖升到 dsh 0.3.0-rc.1**：`engines.dsh` 与 15 条 peer 依赖统一改为 `>=0.3.0-0 <0.4.0-0`，**不再声明 0.2.x 线**。仍在 dsh 0.2.x 的用户请继续用 0.3.0，升级宿主后再装本版（新宿主对不匹配的插件会显式报 `incompatible-version` 并给出豁免命令）。
- **Node 要求提到 `^24.22.3 || >=26.13.1`**（dsh 0.3.0 线的最低版本）。
- **预设基线从 `dsh-v0.3.0-rc.1` 重新拷贝**，两份 `presets/tool-plus-*.patch.yml` 按新基线重新生成，官方新增与删除的行逐条过了一遍。
- **依赖改名与新增**：`@deepseek-ai/dsh-tool-executor-native` → `dsh-tool-registry-native`，新增 `dsh-session-store`、`dsh-session-data-persisted`；cordis 到 `~4.2.0`、schemastery 到 `~3.20.0`。

### Removed

- **移除 `@deepseek-ai/dsh-client-ui-settings-plugins` 依赖**：0.3.0 已无此包（npm 上 404），仓库里也没有引用。

### Fixed

- **浏览器探测 RPC 的权限判定**：0.3.0 删除了 `connection.requestRejection`，改为从 handler 第三参拿到对端身份，非 owner 直接回 403。设置页里「重新检测」这类需要本机权限的调用仍按原规则拒绝。

### 说明

- 本版只更新根包，原生平台包沿用 `18.12.6-plus.2`。
- 内容与 `0.3.1-beta.0` 相同，只把版本号收成正式版并改发 `latest`。
- 仍在 dsh 0.2.x 的宿主请继续用 `@xiaoso/dsh-tool-plus@0.3.0`（0.2.x 线最后一个版本）。

[对比 0.3.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.3.0...tool-plus-v0.3.1)

## [0.3.0] - 2026-11-27

> 正式版：read、grep、glob、edit、write 按上游 Oh My Pi 18.12.6 重做，bash 参数对齐，卡片的显示和几处提示词也一并修正。

### Added

- **read、grep、ast_grep 支持 URL 目标**：内联行选择器（`:50-80`、`:5`、`:-20`、逗号多段）和 `:raw` 都能用。
- **read 支持更多文件类型**：归档（zip、tar、7z 等二十余种）、EPUB、PPTX、XLSX、JSON 和 JSONL。JSON 支持 `?q=`、`?raw`、`?compact`、`?offset=`、`?limit=`。
- **glob 条数可配**：设置页新增「默认条数」和「上限」，默认 100、上限 200（硬顶 2000）。请求超过上限时会提示已夹取。
- **两个实验性开关**：「多条目预检」默认关，写盘前先把所有条目算一遍，任一失败就整体拒绝；「详细失败提示」默认开，匹配失败时附上最接近的整块，可以直接当 `old_string` 重试。
- **写入通道和重试可配**：可选 DSH 原子写（默认）或上游原生直写，edit 和 write 共用；重试次数可配。
- **「bash 命令说明必填」设置**：默认关。打开后 bash 的 `description` 变为必填。
- **卡片行头显示调用里的说明**：调用带「这一步做什么」时，行头按「说明 · 路径/命令」显示；不带时和原来一样。

### Changed

- **bash 参数改用 OMP 的命名**：`timeout`（秒）、`cwd`、`async`，`env` 参数移除。
- **`patch` 只接受结构化的 `edits` 参数**，字符串别名移除。
- **`ast_edit` 默认关闭**：要用的在设置页「Ast Edit」组打开，和 ast_grep 一致。
- **工具说明和系统提示按上游 OMP 18.12.6 重写**：六段系统提示只留“用哪个工具”的短规则，完整用法放进工具描述。默认配置下六段从 1462 字符降到 542。
- **提示词段落顺序回到官方位置**：标准与 PTC 两个预设都按宿主分配表排序，模式规则在前，bash 回到首位。
- **bash 的 `description` 默认可选**（OMP 原版行为），需要必填的可以在设置里打开。
- **URL 读取的行数上限跟随 `read.defaultLimit`**，不再写死 300 行。
- **Windows 下小写字面 `/tmp` 映射到宿主临时目录**：bash 的 `cwd`、前导 `cd`、失效的 `state.cwd` 都按这一条。

### Fixed

- **POSIX 上 bash 丢掉宿主的 PATH**：Linux 和 macOS 上 `cargo`、`go`、`python3`、`javac` 等命令报 `command not found` 的问题已修好。
- **会话目录失效时 bash 的报错**：启动 shell 前校验最终 `cwd`，失效时提示改用绝对路径，不再注册注定失败的作业。
- **edit 的模糊匹配补齐弯引号、不换行空格和零宽字符的归一化**；纯 ASCII 行另走快路径。
- **提示词里三处与实现不符的说法已改正**：glob 承诺了实际不可用的 internal URL，replace 声称“改前没读过会报错”，patch 的失败措辞与引擎输出不符。
- **`ast_edit` 关闭时，edit 不再推荐它**。
- **一张卡片被别的插件占位时，其余卡片照常显示**（以前会整批卡片都不出现）。
- **设置页开关的两种状态配色分开了**：关闭不再和打开一样是浅底深钮。

### 说明

- 原生平台包沿用 `18.12.6-plus.2`，本版只更新根包。

[对比 0.2.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.1...tool-plus-v0.3.0)

## [0.3.0-beta.6] - 2026-11-27

> 测试版：卡片行头会显示调用里写的“这一步做什么”，个别卡片被别的插件占位时也不再整批消失。

### Added

- **卡片行头支持说明文字**：调用里带说明（模型写的“这一步做什么”）时，收起的行头按「说明 · 路径/命令」显示；不带说明时与原来完全一致。bash 卡片本来就这样显示，现在读取、写入、编辑、搜索的卡片也一样。

### Fixed

- **一张卡片被别的插件占位时，其余卡片照常显示**：以前遇到这种情况会整批卡片都不出现，现在只跳过那一张，其余卡片正常工作。

[对比 0.3.0-beta.5](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.3.0-beta.5...tool-plus-v0.3.0-beta.6)

## [0.3.0-beta.5] - 2026-11-24

> 测试版：bash 的 `description` 默认回到可选，设置里仍可改回必填。

### Changed

- **bash 的 `description` 默认改为可选**：beta.4 默认必填，但实测收益不明显，反而多一个必填参数；现在默认按 OMP 原版作为可选参数。设置项「bash 命令说明必填」保留，需要原先行为的打开即可。
- **默认值与提示文案同步**：schema、`resolveConfig` 与设置页说明都改为默认关闭；测试覆盖默认省略 `description` 可调用、打开开关后恢复 required 且缺参被拒。

[对比 0.3.0-beta.4](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.3.0-beta.4...tool-plus-v0.3.0-beta.5)

## [0.3.0-beta.4] - 2026-11-24

> 测试版：bash 的 `description` 默认恢复必填，可在设置里关闭。

### Added

- **`bash 命令说明必填` 设置**：默认开启。关闭后 bash 的 `description` 回到 OMP 原版的可选参数，schema 与参数说明同步切换；默认/关闭两种状态都有 schema 与实际调用的测试。

### Changed

- **bash 的 `description` 默认恢复必填**：beta.3 为了对齐 OMP 把它改成可选，但 PTC 下模型会误以为内层 `bash.description` 和 `run_code.description` 一样可选，漏掉外层必填项而被参数校验拒绝。现在默认必填；确实需要 OMP 行为的可在设置里关闭。

[对比 0.3.0-beta.3](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.3.0-beta.3...tool-plus-v0.3.0-beta.4)

## [0.3.0-beta.3] - 2026-11-23

> 测试版：bash 参数面与 OMP 对齐，工具说明从系统提示下沉到工具描述。

### Changed

- **BREAKING bash 参数对齐 OMP**：`timeoutMs` → `timeout`（秒；`0` 禁用，省略取默认，钳到 `[1s, maxTimeoutMs]`）；`workdir` → `cwd`；`run_in_background` → `async`；删除 `env`（临时环境变量不再支持）；`description` 改为可选。结果里的 `timeoutMs` 改为 `timeoutSeconds` / `requestedTimeoutSeconds` / `timeoutDisabled`。
- **bash 超时与后台提示补齐**：省略 timeout 时描述写默认死线；钳制发生时在结果、`async` 交接和后台完成通知里报出实际值；后台完成只追加提示行，不重复流式正文。
- **系统提示词按 OMP 改为路由**：bash/read/write/edit/glob/grep 六段只保留“用哪个工具”的短规则，完整用法进工具描述；默认配置下六段从 1462 字符降到 542。
- **工具描述对齐 OMP 18.12.6**：bash 描述按 OMP `bash.md` 的要点重写为 DSH 版本（默认死线、后台、输出截断）；edit replace 描述不再无条件推荐 `ast_edit`，`ast_edit` 关闭时删掉该交叉引用。

### Fixed

- **edit 推荐不存在的工具**：`ast_edit` 默认关闭时，replace 描述里不再出现 `` `ast_edit` for structure-aware codemods ``。
- **提示词边界**：补 read/grep/glob 的“不要猜文件 / 不要用 awk / 不要用 `ls **/*.ext`”规则；edit 的 critical 段补 `perl` / `python`；`async` 的死线措辞与 schema 同步。

## [0.3.0-beta.2] - 2026-11-23

> 测试版：bash 工具描述去重，行为无变化。

### Changed

- **bash 工具描述删掉重复的 `[exit code: N]` 说明**：这句与 `tool:bash` 系统提示段重复，现在只留在系统提示里（官方 `dsh-tool-bash` 同样只在提示段讲 marker）；非零退出的 marker 渲染与检查要求不变。

## [0.3.0-beta.1] - 2026-11-23

> 测试版：修提示词段顺序，标准与 PTC 两个预设都回到官方顺序。

### Fixed

- **工具用法段的提示词顺序**：六段（bash、read、write、edit、glob、grep）原先沿用 dsh 0.1.x 的序号 `100–105`，上游改成集中分配表后，它们在 PTC 下排到了「`run_code` 是唯一可直调工具」之前，plan 策略（500）与文件引用（900）也被越过；bash 还落在逐工具指导的末尾。现按官方位置落到 `TOOL_BASH 1000 → TOOL_GREP 1500`：模式规则在前、bash 回到首位，标准与 PTC 同时修正。数值集中在 `src/tool-section-orders.ts`，另有单测钉在宿主分配表上，上游改号会在测试里先红。

## [0.3.0-beta.0] - 2026-11-22

> 测试版：把 read / grep / glob / edit / write 的能力面按上游 Oh My Pi 18.12.6 重做了一遍，另加两组实验性开关。

### Added

- **read / grep / ast_grep 支持 URL 目标**：含内联行选择器（`:50-80`、`:5`、`:-20`、逗号多段）与 `:raw`。取回的内容先落到本会话的产物目录，再走原有的搜索与路径切片。
- **read 认识更多文件类型**：归档（zip、tar、7z 等二十余种）、EPUB、PPTX、XLSX、JSON 与 JSONL。JSON 支持 `?q=`、`?raw`、`?compact`、`?offset=`、`?limit=`。
- **patch 模式与上游对齐**：参数收 `{ path, edits: [{ op, rename, diff }] }`，`op` 可取 `update`（缺省）、`create`、`delete`；同一条目里 `rename` 加 `update` 表示改名。原先的 `patch` 字符串别名删除。
- **glob 条数可配**：设置页新增「默认条数」与「上限」，默认 100、上限 200（硬顶 2000）。请求超过上限时按上游措辞提示已夹取。
- **实验性开关**（设置页新增「实验性」tab）：「多条目预检」默认关，写盘前在内存里把所有条目试算一遍，任一失败整体拒绝并列出失败条目；「详细失败提示」默认开，匹配失败时附最接近的整块，可直接当 `old_string` 重试。
- **写入通道与重试可配**：`writeBackend` 可选 DSH 原子写（默认）或上游原生直写，edit 与 write 共用同一通道；`writeRetryEnabled` 与 `writeRetryCount` 控制重试。

### Changed

- **ast_edit 改成默认关闭**：上游默认开启，但实测 909 个会话、17.4 万次工具调用里只用了 21 次（1.5% 的会话碰过），却让每个会话多付约 271 token 的工具描述。要用的在设置页「ast_edit」组打开，跟 ast_grep 的默认值就此一致。
- **九份工具提示词与上游逐字节相同**：read、write、grep、glob、ast_grep、ast_edit、replace、patch、apply_patch 的正文与上游 18.12.6 完全一致，差异只剩 sanitize 层删掉的几句，逐条记在进度文档。默认工具面（ast_grep 关闭）合计 5830 字符，约 1458 token。
- **URL 读取的行数上限改跟 `read.defaultLimit`**：上游写死 300 行，与本地的 read 设置不一致，这里统一。
- **Windows 下小写字面 `/tmp` 映射到宿主临时目录**，bash 的 workdir、前导 `cd`、失效的 `state.cwd` 同一规则。
- **edit 的路径参数统一叫 `path`**，并只暴露当前 `editMode` 用得到的参数。

### Fixed

- **会话目录失效时 bash 的报错**：启动 shell 前校验最终 cwd，失效时明确提示改用绝对 `workdir` 或 `cd "<绝对路径>" && ...`，不再注册注定失败的作业。
- **edit 模糊匹配补齐弯引号归一化**：之前漏掉 `“ ” ‘ ’`、不换行空格与零宽字符，现在复用同一张替换表；纯 ASCII 行另走快路径，归一时间从约 2507ns 降到约 600ns。
- **提示词里三处与实现不符的说法**：glob 承诺了实际不可用的 internal URL、replace 声称「改前没读过会报错」、patch 的三种失败措辞与引擎实际输出不符，均已改正。

### 说明

- 这批改动只动根包的 JS，原生平台包沿用 `18.12.6-plus.2`。

[对比 0.2.2-beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.2-beta.0...tool-plus-v0.3.0-beta.0)

## [0.2.2-beta.0] - 2026-11-21

> 测试版：修 Linux / macOS 上插件 bash 找不到工具链的问题。

### Fixed

- **POSIX 上 bash 丢掉了宿主的 PATH**：生成 shell 快照的子 shell 之前只拿到一份几乎空的环境，bash 于是把编译期默认值（`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`）写进了快照；这份快照在会话创建时是最后才被加载的，正好盖掉从进程环境继承来的那份 PATH。结果是镜像通过 ENV 加的目录（`/usr/local/cargo/bin`、`/usr/local/go/bin`、JDK 的 bin、conda 的 `python3`）全部消失，`cargo`、`go`、`python3`、`javac` 一律 `command not found`。现在生成快照的子 shell 从宿主环境起步，再叠加 shell 配置，快照里的 PATH 就是真实 PATH 加上用户 rc 自己的调整。Windows 不受影响，那边本来就是最小快照、没有 PATH 这一行。

### 说明

- 这个测试版只动了根包的 JS，原生平台包不重新发布，装的时候沿用 `18.12.6-plus.2`。

[对比 0.2.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.1...tool-plus-v0.2.2-beta.0)

## [0.2.1] - 2026-11-20

> 修一个偶发故障：插件刚被重载或刚升级时，执行 bash 偶尔直接报错、命令一条都没跑。现在照常执行。

### Fixed

- **重载或升级后 bash 偶发无法执行**：宿主重载插件或升级版本之后，模型手里的工具还是重载前那份，调用时拿不到 shell 环境服务，整条命令直接失败。现在拿不到就是拿不到，命令照常执行，只是这一次不会带上插件注入的环境变量（`DSH_HOME`、`DSH_PROFILE` 这几个）。同时在宿主日志里记一条警告并带上会话 id，下次要排查能直接看到。

### 说明

- 这类失败只会出现在重载和升级之后的短暂窗口里，重启一次 dsh 就不会再碰到。README 的安装一节已补上这条提醒。

[对比 0.2.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.0...tool-plus-v0.2.1)

## [0.2.0] - 2026-11-20

> 正式版：原生工具包改由插件自己分发，装上即自带 `zip`、`tree`、`bc`、`gzip` 等系统里常缺的命令；bash 增加 Shell 预热，常用命令不用再等初始化；设置里新增命令面板与路径浏览弹窗。

### Added

- **内建命令开箱可用**：`zip`、`tree`、`bc`、`gzip`、`zstd`、`xz` 等 19 条系统里常缺的命令随插件自带，参数尽量对齐各自的原版工具，做不到的会当场说明原因而不是静默忽略。安装时按平台自动装上对应的原生包，没有额外步骤。
- **Shell 预热**：每个会话第一次执行 bash 之后，插件在后台预建几个已经初始化好的空闲 Shell，后面的命令直接拿现成的用，省掉启动与执行初始化脚本的开销；用掉会自动补足。设置 → Tool Plus → Bash 里有独立的「Shell 预热」一组，可以开关、改每个会话保留几个、以及空闲多久回收。实测常用命令的等待从一两百毫秒降到几毫秒。
- **Windows 路径**：`/cygdrive/c/...` 形式的 Cygwin 路径现在能用了，和 `/c/...`、原生 `C:\...` 混着写都行；读文件、跑程序都认，命令输出仍然保持原生写法。
- **命令面板**（设置 → Tool Plus → Bash → 命令）：把 bash 里能跑的每条命令按来源分开，能看到它实际解析到哪个程序、有没有被同名命令遮住、现在是启用还是被替换。可以逐条指定用插件内建、系统程序，或者自己挑一个可执行文件；也能试跑一次看真实输出，或者一键恢复默认。重名、非法名字、路径不存在都在面板里当场报出来。
- **路径字段可以浏览选文件**：要填绝对路径的地方右边多了「选择…」，弹窗照宿主的目录选择器做，面包屑可点、也能直接输入路径，键盘上下键、首字母跳转都能用。列表只放文件夹和可执行文件，可以切换成显示全部文件。
- **「增强工具包」状态行**：显示这次实际加载的是不是我们的构建、包名与版本，旁边可以「重新检测」；没加载上时按原因给出下一步。

### Changed

- **安装回到一条命令**：Windows 上给宿主补一个不可见控制台的逻辑改由我们自己的原生包完成，插件不再依赖带构建脚本的第三方库，安装时不需要再放行任何构建脚本。
- **原生包独立版本线**：与插件版本解耦，以后升级插件只下载几 MB，不会重新拉上百 MB 的原生包；构建矩阵收敛到上游实际发布的六个平台。
- **Windows 上 bash 起得更快**：以前每条命令都要探测一次 Git 的安装位置，现在探测结果会复用；注册表里已经登记了 Git 的机器连这一步都跳过。单条命令的启动开销从一两百毫秒降到二三十毫秒。
- **预设基线跟随官方 0.2.2-rc.3**：官方给基线加了办公工具行、子代理中断开关与技能目录，我们的差异保持不变，只是跟着走。宿主版本下限同步抬到 rc.3，旧宿主在安装阶段就被明确拒绝，不会装上来再把预设弄坏。
- **命令面板与浮层的外观和交互**：子页签改成二级下划线并固定在内容顶部，滚动长页不跟着跑；浏览弹窗改用宿主同一套遮罩、层级与焦点管理，外观与宿主的「选择工作区目录」对齐；换一条命令时右侧详情块不再闪。
- **「增强工具包」状态收成单行卡片**：折叠时只有一行结论，展开才显示用途说明与完整句子；正常态用主标签色，只有尚未加载与出错才换色。

### Fixed

- 桌面端每条命令都会闪一下控制台窗口：旧版本留下的原生包副本一直遮住新装的那一份，现在只有同一份构建的副本才允许排在前面。
- 原生包文件缺失或装了一半时，不再因为无从比较而拒绝可用的缓存副本，避免整个插件加载失败。
- `cd` 进某个目录后直接跑 `./xxx.exe` 这类相对路径命令，现在按 shell 的当前目录找程序，不再按宿主的进程目录。
- 浏览弹窗被自己的遮罩层盖住、Esc 键归属打架、关窗后焦点掉到页面底部这几处浮层问题。
- 设置页「增强工具包」的说明不再写死内建命令数量，省得以后加了命令又对不上。

### Removed

- 去掉安装期改写官方原生包的做法，不再依赖改写第三方包里的文件。

### 说明

- 没有对应原生包构建的平台（例如 Alpine / musl）会自动回落到官方原版，内建命令不可用，设置页会说明原因。

[对比 0.1.21](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.21...tool-plus-v0.2.0)

## [0.2.0-beta.3] - 2026-11-18

> 预发布：设置里多了一个命令面板，路径字段可以直接浏览选文件；「增强工具包」状态行开始报**实际加载的那一份**。

### Added

- **命令面板**：设置里多一个「命令」页，把 bash 工具能用的命令按来源分三层：插件内建的（`bash`、`read`、`edit`、`grep` 这些）、系统 PATH 里的（这台机器 1185 条，可按来源筛）、以及自己加的可执行文件。每条看得到实际解析到的路径、被哪个同名命令遮住、现在是启用还是被替换；能试跑一次看真输出，也能一键恢复默认。自定义命令写进 `$DSH_HOME/tool-plus/commands.json`，重名、非法名字、路径不存在都在面板里当场报出来。
- **路径字段可以浏览选文件**：要填绝对路径的字段（比如「我的可执行文件」）右边多了「选择…」。弹窗照宿主自己的目录选择器做：面包屑可点、点铅笔直接敲路径、行高 28、文件夹带箭头、文件带大小，只列文件夹和 `.exe/.cmd/.bat/.com`，一个开关可以切到全部文件。定宽 680、定高 500，空目录、读不到、读取中三种状态都画在列表区里，换目录时整窗位置一像素不动。
- 列表支持键盘：上下键、Home/End、PgUp/PgDn、回车进目录或确认、Backspace 与左键回上一级、打首字母跳转。

### Changed

- **浏览弹窗改用宿主的 `Modal`**：遮罩、层级、Esc、Tab 圈定、关闭后的焦点归还都交给宿主那一套，自己不再实现浮层。外观与宿主「选择工作区目录」弹窗对齐（680×500、标题 16px、面包屑行、底栏 16/24）。
- **设置页的子页签改成二级下划线并固定在内容顶部**：滚动长页时页签不跟着跑，切页不再整块重排。
- **命令面板与浮层的动效**：换一条命令不再重放详情块的淡入，浮层进出场统一走 transition（用关键帧做退场拿不到起始值）。
- **「增强工具包」状态改成按运行期实际加载的 addon 判断**：以前只看「平台包装没装、版本是多少」，装了一堆却在跑别处的旧副本也照样显示已加载。现在把实际加载路径算进去——路径落在平台包目录内，或与包内某个 `.node` 大小一致，才算我们的构建；否则报「加载的不是我们的构建」并在展开区给出实际路径。
- **状态行收成单行卡片**：分组标题「增强工具包」+ 描边卡片，跟「预设」「对话卡片」同一套外壳。折叠时只有一行结论（`已加载 {version}` / `加载的不是我们的构建` / `尚未加载`），展开才显示用途说明与完整句子（包名、版本、实际路径）。
- 正常态改用主标签色（它现在是这一行的正文），只有「尚未加载」用三级色、出错才上红。
- **预设基线同步到 dsh 0.2.2-rc.3**：官方这两版（rc.2/rc.3 内容一致）给基线加了三个东西——两个预设都多一行 `tool-office`（`@deepseek-ai/dsh-tool-office`）、`tool-subagent-control` 加 `interrupt: false`，standard 的 `skill-filesystem` 再加 `customSkillDirs`（指向 `dsh-agent-preset` 自带的技能目录）。我们的 delta 一个字节没动，只是跟着基线走。
- **`engines.dsh` 抬到 `>=0.2.2-rc.3`**：新基线引用的 `dsh-tool-office` 从 0.2.2-rc.2 才存在，而 npm `latest` 还停在 rc.1——老宿主挂上会整份预设加载失败。现在下限对齐到我们核验过的 rc.3，旧宿主在安装阶段就被明确拒绝（`incompatible-version`），不会装上来再坏。
- **浏览弹窗的宿主 CSS 冲突改名**：宿主的排版样式里有一份 `.tpp-body`（`max-width:65ch`）会命中同类名前缀，弹窗列表一度只剩 420px 宽。类名前缀统一改成 `tpx-`。

### Fixed

- 平台包自己的 `.node` 不存在时（装了一半、文件被隔离），不再因为「无从比较大小」而拒绝缓存副本——那种情况下缓存是唯一能跑的，照旧用它，避免整个插件加载失败。
- 启动日志里那行原生包信息补上实际加载路径，回落时也能看出到底跑的是哪份。
- 命令面板按审计逐项修了对比度、键盘可达与关闭守卫；新增自定义命令的表单改成固定头，取消与添加回到右上角（原来两个 `flex:1` 平分高度，上半块 351px 全是空白）。
- 连着点不同命令时，右侧详情块不再闪一下。
- 宿主 `Modal` 的遮罩层级是 1000、命令面板是 1300，浏览弹窗被整体盖住过一次；现在按卡片把外层抬到 1400。
- Esc 的归属理清：浏览弹窗自己接管（先退编辑态、再关弹窗），命令面板在弹窗开着时让路；关窗后焦点回到「选择…」按钮，不再掉到 body 上。

[对比 0.2.0-beta.2](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.0-beta.2...tool-plus-v0.2.0-beta.3)

## [0.2.0-beta.2] - 2026-11-17

> 预发布：修 beta.1 的回归——桌面端每条命令都会闪出一个控制台窗口再消失。

### Fixed

- **桌面端不再闪控制台窗口**：Windows 上加载器会把 `.node` 缓存在 `~/.omp/natives/<上游版本>/` 并优先用它，而那个目录只按上游版本号命名，所有发过该版本的分发共用同一格。旧版本留下的副本一直遮住新装的平台包，缺 `hideHostConsole` 这一个导出，宿主于是拿不到隐藏控制台，每条命令的控制台子进程都要自己新建窗口。现在缓存副本必须和平台包是同一份构建（同样是逐字节拷贝）才允许排在前面，否则跳过且不覆盖，由平台包直接加载。
- 宿主控制台的降级结果（原生包不可用 / 分配失败）从 debug 改为**警告**日志，这类静默失效下次可以直接在日志里看到，不用再靠闪窗倒推。

[对比 0.2.0-beta.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.0-beta.1...tool-plus-v0.2.0-beta.2)
## [0.2.0-beta.1] - 2026-11-16

> 预发布：安装回到一条命令。Windows 的隐藏控制台改由我们自己的原生包完成，插件因此没有任何构建依赖。

### Changed

- **安装不再需要 `--allow-build`**：Windows 上「给宿主补一个不可见控制台」的逻辑从 koffi FFI 挪进我们自己的原生 addon（`hideHostConsole()`），插件不再依赖 koffi，安装时也就没有安装脚本要放行。README 的两条安装命令都简化成裸 `dsh plugin add` / `pnpm add`。
- 原生包升到 `18.12.6-plus.2`（多出宿主控制台导出），六个平台包与 `optionalDependencies` 同步。
- 宿主已有控制台（在终端里跑 CLI）时仍然什么都不做；只有 GUI 宿主才分配并隐藏一个新控制台。

### Fixed

- pnpm 11+ 上不加 `--allow-build=koffi` 时 `dsh plugin add` 以 `ERR_PNPM_IGNORED_BUILDS` 退出 1（包装上了、命令失败）——依赖去掉后这条路不存在了。

[对比 0.2.0-beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.2.0-beta.0...tool-plus-v0.2.0-beta.1)

## [0.2.0-beta.0] - 2026-11-16

> 预发布：原生包改由我们自己的平台包分发。装上即自带 zip/tree/uuidgen/strings/hexdump/rev/free/bc 八个内建命令，不再只有官方原生包那一套。

### Added

- **内建命令开箱可用**：安装插件时按平台自动装上我们构建的原生包（Linux x64/arm64、macOS Apple Silicon/Intel、Windows x64/ARM64），无需任何额外步骤。
- **设置 → Tool Plus → 全局**新增「增强工具包」状态行：显示当前加载的是我们的构建还是官方原版、包名与版本，旁边可「重新检测」。未启用时按三种原因给出下一步（系统没有对应构建、安装时没装上、版本不匹配）。
- 启动日志加一行，说明本次用的是哪个原生包；回落到官方原版时改为警告，并点名因此不可用的命令。

### Changed

- 原生包用独立的版本线 `<上游版本>-plus.<n>`，与插件版本解耦：以后升级插件只是几 MB，不会重新下载上百 MB 的原生包。
- 原生构建矩阵收敛到上游实际发布的六个平台目标。

### Removed

- 去掉安装期改写官方原生包的做法（postinstall 脚本与启动期自愈入口）：改为直接分发我们自己的原生包，不再依赖改写第三方包内的文件。

### 说明

- 没有对应构建的平台（例如 Alpine/musl）会自动回落到官方原生包，八个内建命令不可用，设置页会明确说明原因。

[对比 0.1.21](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.21...tool-plus-v0.2.0-beta.0)

## [0.1.21] - 2026-11-13

> 正式版：新增可编辑的 Shell 初始化脚本，修掉 Windows 上裸 `bash` 命中 WSL 的问题；工具描述不再夸大跨调用状态保持。

### Added

- **Shell 初始化脚本**（设置 → Tool Plus → Bash）：每次创建 shell 时执行一段可编辑脚本，可改 PATH、加别名、导出变量；弹窗内可编辑、试运行（原样执行并显示输出）、恢复默认。没有保存过个人脚本时使用内置默认版本，随插件版本更新。
- 内置默认脚本把探测到的真实 Git Bash 目录排到系统目录之前，裸 `bash` 与嵌套 `bash` 都落到 Git Bash，而不是 WSL 转发程序。

### Fixed

- 初始化脚本在默认配置下不再形同虚设：此前只有前台直连会执行，走作业通道（自动转后台、显式后台运行）时被跳过。
- Windows 的 shell 发现不再把 WSL 转发程序或应用商店的占位程序当成宿主 bash；可移植版 Git 这类没有注册表项的安装也能反推出安装根目录。
- bash 工具的描述不再声称环境变量、别名跨调用保持：自动后台开启时如实说明只有工作目录会保留。

### Changed

- 设置页新增「Shell 初始化」分组，放启用开关与会话初始化脚本，开关默认开。

[对比 0.1.20](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.20...tool-plus-v0.1.21)

## [0.1.21-beta.1] - 2026-11-12

> 修复 issue #6：0.1.21-beta.0 的 Shell 初始化脚本在默认配置下不执行。

### Fixed

- Shell 初始化脚本现在也作用于作业路径（默认自动后台、`run_in_background`）；此前只有直连路径会 source，默认配置下等于没生效。
- 补充回归覆盖：作业路径参数透传、真实作业 shell 执行、真插件工具层默认配置。

[对比 beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.21-beta.0...tool-plus-v0.1.21-beta.1)

## [0.1.21-beta.0] - 2026-11-11

> 修复 issue #5：Windows 上裸 `bash` 不再命中 WSL 转发 stub。

### Added

- **Shell 初始化脚本**（设置 → Tool Plus → Bash）：每次创建 shell 时执行一段可编辑脚本，可改 PATH、加别名、导出变量。固定路径 `$DSH_HOME/tool-plus/bash-init.sh`；弹窗内可编辑、试运行（原样执行脚本并显示它的输出）、恢复默认。没有个人副本时执行内置默认版本，随插件版本更新。
- 内置默认脚本把插件探测到的真实 Git Bash 目录排到系统目录之前；前缀经 `TOOL_PLUS_PATH_PREFIX` 注入，脚本文件本身与平台无关。

### Fixed

- Windows 的 shell 发现不再把 `C:\Windows\System32\bash.exe`（WSL 转发 stub）或 WindowsApps 的 shim 当成宿主 bash；PortableGit 这类没有注册表项的安装，也能从 `where git` 反推安装根目录。

### Changed

- 配置新增 `bashInitEnabled`（默认开）；开关与脚本编辑收在同一个「Shell 初始化」分组里。

[对比 0.1.20](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.20...tool-plus-v0.1.21-beta.0)

## [0.1.20] - 2026-11-07

> 正式版：预设新增「跟随官方」动作，官方升级后不必等插件发版。

### Added

- **设置 → Tool Plus → 预设新增「跟随官方」**：读取当前环境官方随附的预设声明，套上本插件的增量（去掉宿主面三行、pwsh 关闭、加文档行）后整份写入 profile 配置。我们的预设落后于官方时，按钮旁显示「推荐」标签。
- 派生规则是纯函数（`src/presets/rebase.ts`），测试钉住它与随包生成物逐值相等，两边漂移会立即变红。

### Changed

- 「跟随官方」与「对齐模板」一样需二次确认；确认框与动作结果出现时自动滚入视口。
- 预设的 `engines.dsh` 下界保持 `0.2.2`，行为与 0.1.19 一致；README 补充了 0.2.2 下「加载失败」的修复步骤。

[对比 0.1.19](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.19...tool-plus-v0.1.20)

## [0.1.19] - 2026-11-05

> 正式版：把 `engines.dsh` 的下界对齐到实际支持的 0.2.2 线。

### Changed

- **`engines.dsh` 下界抬到 `0.2.2`**（`>=0.2.2-0 <0.3.0-0`，15 条 peer 同步）：预设快照取自 0.2.2 基线，0.2.1 宿主上 PTC 预设引用的 `@deepseek-ai/dsh-tool-executor-ptc` 根本不存在，装上也用不了；声明下限现在和实际支持的版本一致，0.2.1 用户留在 0.1.17。

[对比 0.1.18](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.18...tool-plus-v0.1.19)

## [0.1.18] - 2026-11-05

> 正式版：预设快照跟上 dsh 0.2.2 基线，修掉 0.2.2 上两个预设加载失败的问题。

### Changed

- **dsh 依赖升到 `0.2.2-rc.1`**：34 条 `devDependencies` 与 `@deepseek-ai/dsh-brand` 精确钉到该版本；`engines.dsh` 与 peer 范围不动（`>=0.2.1-0 <0.3.0-0`，仍是同一条 minor 线）。
- **预设基线重拷自 dsh 0.2.2-rc.1**：`presets/baseline/{standard,ptc}.patch.yml` 与官方逐字节一致，两个 `tool-plus-*` 预设重新生成；README 的 dsh 版本口径同步为 `v0.2.2-rc.1`。
- 测试夹具适配 0.2.2 的宿主 API（工具批调用、`jobs.readAt`、`session-projection`），插件运行时源码零改动。
- 预设生成器现在把基线里的 `!!js` 表达式原样回写成 tag，不再退化成普通 map（否则平台门会被悄悄丢掉）。

### Fixed

- **0.2.2 上 `tool-plus-standard` / `tool-plus-ptc` 加载失败**（[#3](https://github.com/xiaoso456/dsh-tool-plus/issues/3)）：0.2.2 删掉了 `@deepseek-ai/dsh-tool-subagent-control/list-agents` 这条子路径导出，旧预设里还挂着 `tool-subagent-list-agents` 一行，预设注册表 mount 时整份失败并报 `never started`，绑着这两个预设的旧会话也恢复不了。重拷基线后该行随官方基线一起消失；同批跟进的还有 `modelSelectionSettings` → `modelSelection` + `modelDiscovery`，以及 PTC 的 `tool-presentation` → `tool-executor-ptc`。

[对比 0.1.17](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.17...tool-plus-v0.1.18)

## [0.1.17] - 2026-10-28

> 正式版。先发过 `0.1.17-beta.0` / `0.1.17-beta.1` 到 `beta` 通道，本版是 `0.1.17-beta.1` 的正式版。

### Changed

- **内置工具链升级到上游新版本**，用户可感知的变化：
  - 编辑冲突提示更明确：文件缺少快照标签时直接给出当前标签；锚定到未完整显示的超长行时，提示重新读取对应行的完整内容，而不是给一段截断预览。
  - 超长行的编辑更安全：没有完整读过的长行不再允许直接写入，避免只看到部分内容就改错。
  - Bash 内置命令的一批修复：Windows 上可删除只读目录、跨盘移动保留时间戳与权限、中文输出不再乱码、搜索不再把重定向输出当输入、`tail -F` 不再误报文件被替换，以及 `sed`、`sort`、`read` 等命令在词边界、locale 与 UTF-8 上的行为修正。
  - 搜索与编辑性能提升：大结果集的 grep 内存占用下降，编辑结果的读取格式化更快，Windows 上文件类内置命令（查找、删除、建目录、列目录、查看属性）提速。

### Fixed

- **grep 不再误报「只搜索了前 4 MB」**：显式指定一个大于 4 MB 的文件时，搜索本身已覆盖完整文件，结果末尾却仍附带「只搜索了前 4 MB」的提示。现在该提示已移除，4 MB 之后的内容正常返回匹配。

[对比 0.1.16](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.16...tool-plus-v0.1.17)

## [0.1.17-beta.1] - 2026-10-26

> 测试版：修正 grep 对显式大文件的误导提示，请安装 beta 通道验证。

### Fixed

- **grep 不再误报「只搜索了前 4 MB」**：显式指定一个大于 4 MB 的文件时，搜索本身已覆盖完整文件，结果末尾却仍附带「只搜索了前 4 MB」的提示。现在该提示已移除，4 MB 之后的内容正常返回匹配。

[对比 0.1.17-beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.17-beta.0...tool-plus-v0.1.17-beta.1)

## [0.1.17-beta.0] - 2026-10-26

> 测试版：内置工具链跟随上游升级，请安装 beta 通道验证。

### Changed

- **内置工具链升级到上游新版本**，用户可感知的变化：
  - 编辑冲突提示更明确：文件缺少快照标签时直接给出当前标签；锚定到未完整显示的超长行时，提示重新读取对应行的完整内容，而不是给一段截断预览。
  - 超长行的编辑更安全：没有完整读过的长行不再允许直接写入，避免只看到部分内容就改错。
  - Bash 内置命令的一批修复：Windows 上可删除只读目录、跨盘移动保留时间戳与权限、中文输出不再乱码、搜索不再把重定向输出当输入、`tail -F` 不再误报文件被替换，以及 `sed`、`sort`、`read` 等命令在词边界、locale 与 UTF-8 上的行为修正。
  - 搜索与编辑性能提升：大结果集的 grep 内存占用下降，编辑结果的读取格式化更快，Windows 上文件类内置命令（查找、删除、建目录、列目录、查看属性）提速。

[对比 0.1.16](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.16...tool-plus-v0.1.17-beta.0)

## [0.1.16] - 2026-10-21

> 正式版。先发过一版内容相同的 `0.1.16-beta.0` 到 `beta` 通道，本版是它的正式版。

### Fixed

- **pi-natives Node 兼容与 pnpm store 隔离**：新增启动期自愈入口 `lib/pi-natives-bootstrap.mjs`，在加载插件前修复 `@oh-my-pi/pi-natives/native/loader-state.js` 的 `import.meta.dir`；postinstall 改为 copy-on-patch（临时文件 + rename 断 pnpm store 硬链接），已修复但仍在共享 inode 上的文件会 detach。精确解析改用 `import.meta.resolve`，避免 `createRequire.resolve` 对 ESM-only 包报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。

[对比 0.1.15](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.15...tool-plus-v0.1.16)

## [0.1.16-beta.0] - 2026-10-21

### Fixed

- **pi-natives Node 兼容与 pnpm store 隔离**：新增启动期自愈入口 `lib/pi-natives-bootstrap.mjs`，在加载插件前修复 `@oh-my-pi/pi-natives/native/loader-state.js` 的 `import.meta.dir`；postinstall 改为 copy-on-patch（临时文件 + rename 断 pnpm store 硬链接），已修复但仍在共享 inode 上的文件会 detach。精确解析改用 `import.meta.resolve`，避免 `createRequire.resolve` 对 ESM-only 包报 `ERR_PACKAGE_PATH_NOT_EXPORTED`。

[对比 0.1.15](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.15...tool-plus-v0.1.16-beta.0)

## [0.1.15] - 2026-10-18

### Added

- `docs/benchmark/sbml-compare-ops.md`：四种 harness（官方标准模式 / dsh-ops / 本插件 / 本插件关闭命令拦截）的完整基准报告，含逐题矩阵；README 的「性能」一节直接链到它（`.gitignore` 为此加了 `!docs/benchmark/` 例外）

### Changed

- **命令拦截默认改为关闭**（`interceptorEnabled` 默认 `false`）：SWE-bench Multilingual 实测中，拦截 `grep` 会让模型放弃 shell 搜索、改用 `read` 碎读（`read` 调用 459 次 vs 官方 225 次），步数与 token 随之上升；关闭后二者明显回落。需要主动引导模型改用专用工具时，在设置页打开该开关即可
- README（中英）新增「性能」一节：与官方标准模式的对比表（解题率、步数、总/净 token、系统提示词、`read` 调用次数、`bash` 每次调用耗时与返回 token、结束后上下文长度、平均耗时），并附测量口径与结论

[对比 0.1.14](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.14...tool-plus-v0.1.15)

## [0.1.14] - 2026-10-17

> 正式版。先发过一版内容相同的 `0.1.14-beta.0` 到 `beta` 通道，本版是它的正式版。

### Added

- **兼容性声明改用官方口径**：新增 `engines.dsh: ">=0.2.1-0 <0.3.0-0"`。dsh 0.2.1-alpha.5 起宿主优先按它判定（声明了它就不再参与 peer 判定），peer 只留给不认识该字段的老宿主与 pnpm 做镜像，两处写的是同一串
- **e2e 浏览器验收通道**：`e2e/` 装真浏览器点真界面——配置、启动接线（隔离 `DSH_HOME`、进程内假供应商、带令牌地址运行时发布）、6 条用例（会话工具面、agent 发送、亮暗双主题、工具失败如实交回、read 真图、设置页开关改工具面）；npm 脚本 `e2e:browser`
- 验收产物双写：`e2e/.e2e/`（每轮重写）与 `docs/e2e-evidence/`（留给人回看的稳定副本），两者都不入库

### Changed

- **dsh 依赖升到 `0.2.1-rc.1`**：15 条 peer 由 `>=0.2.0-0 <0.2.1-0` 整段重写为 `>=0.2.1-0 <0.3.0-0`（本轮有源码适配，故不追加并集），`devDependencies` 精确钉 `0.2.1-rc.1`，镜像检查无缺失
- `@deepseek-ai/dsh-invariants` 移除：0.2.1 线官方不再发布该包，且 `src/` 零导入
- 预设基线重拷自 `@deepseek-ai/dsh-web-app@0.2.1-rc.1` 并重新生成（与 alpha.5 的 presets 逐字节相同）；官方 delta 复核为：persona 去掉 cwd 后缀、新增 time-context 与 tool-schedule 两行、plan 提示词改述、删三条 disabled 行、新增 disabled 行 tool-plugin-market——我们自己的四项 delta 未动
- `typecheck` 现在同时检查 `tsconfig.json` 与 `e2e/tsconfig.json`；README 的 dsh 版本口径更新为 `v0.2.1-rc.1`
- README 头部语言切换与徽标重排（两组居中）

### Fixed

- 工具卡片适配 rc.1 新增的必填 `commandLine` 标签（`terminalBlockLabels` + `locale` 字典 zh/en）
- 搜索类卡片折叠头不再被超长 `scope` 挤扁：新增 `clipScope`，超过 28 字符时保尾段、切在路径边界（此前 AST Grep 的主体会被挤成 `exp…`）
- 写入 / 编辑 / AST Edit 三行的 meta 补上 `·` 分隔符，与 Bash/Grep/Glob 行一致
- 单测里后台作业 id 的断言适配上游行为变更（`bash-<计数>` → `bash-<短 UUID>`）
- e2e 设置入口改走真实路径「账号菜单 → 设置菜单项」（宿主把 `settings.launcher` 槽位交给了账号菜单）

### Removed

- `tests/support/harness/capture-web.ts` 与 npm 脚本 `e2e:web`（2026-10-13 退役，整页截图、轨迹页、录屏等能力已被 e2e 浏览器通道吸收）

[对比 0.1.13](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.13...tool-plus-v0.1.14)

## [0.1.13] - 2026-10-06

### Added

- 插件页元信息：`locale/zh.json`、`locale/en.json` 提供标题与描述（「Oh My Pi 工具增强」/「Oh My Pi Tools」），`assets/icon.png` 提供图标（384×384、圆角按 8 倍超采样抗锯齿）
- `package.json` 顶层 `icon` 字段指向图标：宿主 0.2.0-rc.2 只读「导出的 package.json」里的顶层 `icon`，不认 `./icon` 导出（后者是 0.2.1-alpha.1 才有的解析路径）
- README 头部改为居中图标 + 艺术字词标（`assets/wordmark.png`，逐词纯色；由 Jua 渲染，字体 SIL OFL 1.1，只随包出图、不分发字体文件）；仓库内保留源图 `assets/icon-source.png`（不进 npm 包）

### Changed

- `peerDependencies` 15 条由逐条精确 `0.2.0-rc.2` 改为三位数范围 `>=0.2.0-0 <0.2.1-0`：0.2.0 线内的 rc 与正式版都不再被静默跳过，0.2.1 线（含 alpha）仍不放行
- `devDependencies` 补齐 peer 缺失的 5 条镜像（`dsh-agent-preset`、`dsh-agent-preset-registry`、`dsh-attachment`、`dsh-fs`、`dsh-sandbox`），依据 harness `docs/cookbook/adding-a-package` 的「每个 dsh peer 都要在 devDependencies 里镜像」；`pnpm-lock.yaml` 随之重算

### Removed

- 不再往仓库里放 `.release-notes-*.md`（含 0.1.6 遗留文件一并删除），`.gitignore` 忽略该模式；GitHub Release 正文改为按需从本节生成

[对比 0.1.12](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.12...tool-plus-v0.1.13)

## [0.1.12] - 2026-09-29

### Changed

- dsh 依赖对齐 `0.2.0-rc.2`：44 处 `@deepseek-ai/dsh-*` pin 由 `0.2.0-rc.1` 升级（`@deepseek-ai/cordis` 仍 `~4.0.4`、`@deepseek-ai/schemastery` 仍 `~3.18.4`，两者未变）
- 预设基线复核：官方 `packages/bundle/web-app/presets/{standard,ptc}.patch.yml` 在 rc.2 与 rc.1 **逐字节相同**，随包的两个预设内容不变
- README 的 dsh 版本口径更新到 `0.2.0-rc.2`

[对比 0.1.11](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.11...tool-plus-v0.1.12)

## [0.1.11] - 2026-09-28

### Added

- 端到端测试支持套件（随仓库走，不进 npm 包）：`tests/support/mock-openai/` 是一个脚本化的**假 LLM 服务**（协议帧构造 / 场景模型 / HTTP 服务 / CLI / 场景 JSON / 自检），`tests/support/harness/` 是把它接到**真 dsh** 上的驱动
- npm 脚本 `e2e`（headless 跑完 8 个工具并硬断言）、`e2e:web`（起真 web 实例并把对话与轨迹截图）、`mock:llm`（单独起假供应商）

### Changed

- dsh 依赖对齐 `0.2.0-rc.1`：44 处 `@deepseek-ai/dsh-*` pin 由 `0.1.7-rc.2` 升级（`@deepseek-ai/cordis` 仍 `~4.0.4`、`@deepseek-ai/schemastery` 仍 `~3.18.4`，两者未变）
- 预设基线重新核对：官方 `packages/bundle/web-app/presets/{standard,ptc}.patch.yml` 在 0.2.0-rc.1 与 0.1.7-rc.2 **逐字节相同**，随包的两个预设内容不变
- README 与仓库须知把 dsh 版本口径更新到 `0.2.0-rc.1`，并写明宿主对 peer 不匹配的 bundle 是**静默跳过**（症状是插件工具消失、补丁层不生效，而非启动报错）
- `scripts/tool-result-aggregate.mjs` 不再硬编码本机会话目录，改从 `$TOOL_RESULT_SESSIONS` / `$DSH_HOME` 解析

[对比 0.1.10](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.10...tool-plus-v0.1.11)

## [0.1.10] - 2026-09-26

> 正式版。原先分列的 `0.1.10-beta.1` ~ `0.1.10-beta.3` 三节已并入本节。

### Added

- Windows：挂载时给宿主进程分配一个不可见控制台，宿主的所有 console 子进程改为继承它 —— 上游 pi-shell 的 `where git` 探测不再**每条命令**新建一个可见窗口（桌面端宿主是 GUI 子系统镜像，分配出的控制台没有可见窗口，启动过程不闪窗）
- 预设改动前落一份备份：`<profile>/cordis.patch.yml.bak-<插件版本>`，同名不覆盖
- 设置页检测到旧版 `$DSH_HOME/.agent-presets` 目录时提示可安全删除
- `presets/baseline/`（官方随附 preset 补丁的逐字节快照）、`scripts/build-preset-patches.mjs`（基线加 delta 生成两个补丁文件）、`tests/unit/preset-patches.spec.ts`
- npm 脚本 `presets:build` / `presets:check`

### Changed

- 预设改为随包声明：`dsh.bundle.patch` 增加 `presets/tool-plus-{standard,ptc}.patch.yml`，各插入一条 `@deepseek-ai/dsh-agent-preset` 行；不再写 `$DSH_HOME/.agent-presets`，启动不再写盘
- 预设内容重新基线到 dsh 0.1.7，`order` 改为 20 / 21；跟随官方的 `workflow-ptc`、`tool-plugin-manager`、`tool-ralph` 关闭、`tool-web.config.fetch: true`
- 预设面板改为三个动作：最小更新、对齐模板、恢复随包；写入委托 `ctx.configEditor`（profile 锁、配置校验、原子写、失败回滚）
- 面板状态改为「随包默认 / 已自定义」；来源只区分本插件声明与别处声明，别人的预设只提供最小更新
- 设置面只保留左侧独立的 Tool Plus 页：不再向官方「内置插件」页注册 tab，同一份配置不再有两个入口
- dsh 依赖对齐 `0.1.7-rc.2`：42 处 `@deepseek-ai/*` pin 由 `0.1.5-rc.1` 升级，`@deepseek-ai/cordis` 改 `~4.0.4`、`@deepseek-ai/schemastery` 改 `~3.18.4`
- 后台作业契约迁移到 0.1.7：`JobHooks` 收窄为 `{ cancel, done }`，输出改由 `JobSpec.output` 与 `JobHandle.append/updateProgress` 承载，`JobSpec.owner` 由 `Agent` 改为 `SessionId`
- 设置面迁移到 0.1.7：移除 `ctx.settings.installSection`、`SettingsScope`、`ctx.settingsScope`、`settings.plugin.item` slot、`CardShell`，改注册到 `settings.plugins.tab`
- Web 工具卡片适配 0.1.7 原语：图标改名、错误态判据、补 `codeBlock.*` 与 `noExitLabel` 文案、移除 `DiffBlockLabels.files`
- 清单声明补 `dsh.manifestVersion: 1`
- 新增可选依赖 `koffi@^3.3.1`（原生 FFI，含 `cnoke` 预编译安装脚本，pnpm 需放行构建；放行方式见 README「从 npm 安装」）
- 隐藏控制台用的 FFI 只从本包自己的 `optionalDependencies` 解析（运行时 `createRequire`），不再去宿主运行时的 `node_modules` 里按路径查找
- 安装说明拆成「Web 端 / 桌面端」两节，两条安装命令都补 `--allow-build=koffi`
- 注释清理：删掉 41 行纯装饰（横幅横线）与复述代码的注释，涉及 11 个文件；代码字节未变

### Fixed

- 预设无法挂载：`delegation` 组内挂着的 `@deepseek-ai/dsh-workflow-worker-thread` 在 dsh 0.1.7 已改名为 `dsh-workflow-ptc`
- 预设的目录机制在 0.1.7 上失效（registry 不再扫目录，`list()` 不再返回 `path`/`trust`）
- 在桌面端这类没有控制台的宿主里，生成 shell 快照、探测「安全 rm」这两条一次性 shell 不再闪出控制台窗口（两处 `spawn` 补 `windowsHide`）
- 跑测试会写入开发机真实的 `~/.dsh`
- 类型解析回退到工作区外的 `node_modules`，导致 `Branded<'AttachmentId'>` 的两个声明点被判为不兼容

### Removed

- 目录机制实现：`src/presets/paths.ts`、`src/presets/install.ts`、`src/presets/rewrite.ts`、`presets/<id>/`、`presets/install-presets.mjs`、`presets/package.json`，以及 `presets:install` 脚本
- 设置卡片组件 `src/client/BashPlusCard.tsx` 与 `settings.plugins.tab` 注册（随去 tab 一并移除）

[对比 0.1.9](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.9...tool-plus-v0.1.10)

## [0.1.9] - 2026-09-20

### Added

- 设置页新增预设面板（Tool Plus → 预设）：可对比本地预设与随包模板，只更新冲突的工具行，或整份重置为所选模板
- 预设面板显示两项状态：工具行是否已接入本插件、与所选模板相差几处
- 各动作按钮带问号图标，悬停可看该动作具体做什么

### Changed

- 预设随插件安装：安装插件后不再需要单独安装预设包，两套模板首次启动时自动写入
- 设置页按钮与状态色改为与宿主一致

### Fixed

- 预设面板此前读不到状态，一直显示部署不可用
- 动作说明浮层此前会被设置面板遮挡或被裁切，文字颜色在浅色主题下难以辨认

[对比 0.1.8](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.8...tool-plus-v0.1.9)

## [0.1.8] - 2026-09-17

> 正式版，发布在 `latest`。与 `0.1.8-beta.4` 逐字节同码，只多了设置页的「Web 卡片」tab 与安装说明；原先分列的 `0.1.8-beta.1` ~ `0.1.8-beta.4` 四节已并入本节。

### Added

- 对话里的工具卡片：`write` / `read` / `edit` / `grep` / `glob` / `bash` / `ast_grep` / `ast_edit` 八个工具全部改用本插件自己的卡片，关掉「Web 工具卡片」开关即回到官方行，旧会话回放同样出卡
- `read` 卡片读到图片直接显示，可点开看原图，多图按小图库排列
- 卡片折叠行补上这次调用的事实：`read` 带行选择器的路径、搜索的范围与计数、`bash` 真正执行的命令、`ast_edit` 的改写规则
- 卡片行首照搬官方：按工具显示图标，出错红点、被中断琥珀点，运行中整行扫光
- 画不出详细卡片的退化行不再显示「N 个参数」，改为路径 / 命令 / 搜索模式，且路径可点（能不能预览由右侧栏决定）
- 设置页新增「Web 卡片」tab，开关从 Bash tab 迁出

### Changed

- 安装命令加上 `--allow-build=@xiaoso/dsh-tool-plus`：pnpm 10.4+ 不加会报 `ERR_PNPM_IGNORED_BUILDS` 装不上，README 另给出 `allowBuilds` 与 `pnpm approve-builds --all` 两种放行方式
- 卡片折叠行改为从左往右排布，不再出现两种对齐
- 图片的圆角 / 边框 / 底色对齐官方，加载时按最终尺寸占位，图片出来不跳版

### Fixed

- 搜索零结果、`bash` 超时或被取消、`timeoutMs: 0`、自动转后台的调用不再显示成成功或退回通用样式
- 被中断的调用改判为琥珀点 +「已停止」（此前误判「失败」）
- 退化行路径此前点不动、关闭原图后焦点会丢，均已修

### 说明

- 模型可见的部分一律未改：工具名、参数名、描述、提示词、输出文本、报错文案；只用官方公开导出的插件 API，不引入新的运行时依赖
- 一处刻意偏离：运行扫光尊重系统的「减少动态」偏好，官方那套动画没有这道门

[对比 0.1.7](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.7...tool-plus-v0.1.8)

## [0.1.7] - 2026-09-13

> 正式版，发布在 `latest`。**与 `0.1.7-beta.1` 逐字节同码**——只多了版本号与本节说明，没有为新版本再动一行代码。
> 自 `0.1.6` 起的完整清单见下方两个 beta 节，要点如下。

### Changed

- **hashline 引擎不再 vendored**：上游 18.x 删掉 TS `packages/hashline`、重写为 Rust `crates/pi-edit`。我们删除旧 TS 引擎（21 文件 / 7245 行），改由 `src/tools/hashline/native/` 薄适配层驱动 `@oh-my-pi/pi-natives` 18.1.17 的 Rust 引擎；`@oh-my-pi/*` 全家族锁步 17.3.5 → 18.1.17（pi-natives 兼容补丁与 postinstall 自愈两条轨道都保留）
- notebook 解码统一走引擎自身 codec（`notebookToEditableText`）：read 铸的 tag 与引擎校验活文件跑**同一份代码**，删除第二套 TS 渲染器
- presets：plan-mode 提示词与官方对齐

### Fixed

- 发布物补上 TypeScript 声明文件（`build` 顺序改为 `tsdown && tsc && copy-assets`；此前 `tsdown` 的 `clean` 会在打包前清掉 `lib/types`，TS 使用者报 `TS7016`）
- hashline 模式下 `write` 的前缀清理判断对齐上游（数组身份比较 → 文本比较）：此前每次写盘都误报 `auto-stripped hashline display prefixes`，且畸形/legacy 头会被原样写进文件
- hashline 编辑 `.ipynb` 必然失败（引擎已序列化，写盘腿又序列化一次）
- 带 UTF-8 BOM 的 `.ipynb` 在 read 侧报 `Invalid JSON in notebook`
- 多文件补丁部分落盘时重新带上 `Sections already written` 诊断
- `Bun.which` 缺失、`Bun.hash` 忽略 `seed`

### Added

- hashline 回归测试四件套：`native-writer`、`native-partial-write`、`notebook-hashline`、`native-adapter-surface`（适配层 30/30 运行时导出 + 上游夹具 226 例）
- `packaging-artifacts.spec.ts`（守住每条被广告的声明路径）与 `write-hashline-prefix-strip.spec.ts`（前缀清理 6 用例，修前 1/6 通过）

### 已知收窄

- 畸形 notebook（`source` 含非字符串元素、孤立代理项）行为改为与 Rust 引擎一致，详见 `0.1.7-beta.0` 节

[对比 0.1.6](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.6...tool-plus-v0.1.7)

## [0.1.7-beta.1] - 2026-09-12

> beta 预发布：供试用与验证，**不推 `latest`**（`npm dist-tag` 为 `beta`）。

### Fixed

- 发布物补上 TypeScript 声明文件。`build` 原本先跑 `tsc`（`emitDeclarationOnly` → `lib/types`）再跑 `tsdown`，而 `tsdown.config.ts` 的 outDir 是 `lib` 且 `clean: true`（用于清陈旧 chunk），会整体清空 `lib/` —— 声明文件在打包前就被删掉，而 `types` / `exports[*].types` 仍指向 `lib/types/**`。0.1.7-beta.0 及更早的发布物一个 `.d.ts` 都没带，TS 使用者报 `TS7016: Could not find a declaration file`。现顺序改为 `tsdown && tsc && copy-assets`，并加 `tests/unit/packaging-artifacts.spec.ts` 守住「每条被广告的声明路径都必须存在、声明图内的相对引用必须可解析」
- 修复 hashline 模式下 `write` 的前缀清理判断：`stripWriteContentWithPotentialLooseHeader` 用**数组身份**比较（`cleaned !== lines`）判断是否剥掉了前缀，而 `stripHashlinePrefixes` 走 pi-natives、跨边界必然返回新数组 —— 判断恒真。后果有二：① `stripped` 恒为 true，每次写盘都报 `auto-stripped hashline display prefixes`（哪怕什么都没剥，误导模型以为内容被改过）；② 提前 return 让「松散 header 兜底」成为死代码，畸形/legacy 头（`[h#1]`、`[a.ts#]`、6 位或非 hex tag）会被**原样写进文件**（连 `[path#tag]` 头行和 `1:` 行号前缀一起），而上游会清理成裸内容。现恢复上游实现（两处文本比较，与上游逐字一致），新增 `tests/unit/write-hashline-prefix-strip.spec.ts`（6 用例，真实链路；未修前 1/6 通过）

[对比 0.1.7-beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.7-beta.0...tool-plus-v0.1.7-beta.1)

## [0.1.7-beta.0] - 2026-09-12

> beta 预发布：供试用与验证，**不推 `latest`**（`npm dist-tag` 为 `beta`）。

### Added

- hashline 回归测试四件套：`native-writer`（写盘回调三分支 + 守卫 + 错误路径）、`native-partial-write`（部分落盘诊断）、`notebook-hashline`（`.ipynb` 读→编辑→二次编辑）、`native-adapter-surface`（适配层 30/30 运行时导出全覆盖 + 上游夹具语料 226 次调用，101 条不可达逐条登记）

### Changed

- **hashline 引擎不再 vendored**：上游 18.x 删除 TS `packages/hashline`、把编辑引擎重写为 Rust `crates/pi-edit`。我们删除旧 TS 引擎（21 文件 / 7245 行），改由 `src/tools/hashline/native/` 薄适配层驱动 `@oh-my-pi/pi-natives` 的 Rust 引擎（`EditStore` / `EditSession` / `EditPolicy` / 写盘回调）；`@oh-my-pi/hashline` alias 重指到适配层；12 个测试文件迁移到 native harness，并把上游 226 例夹具纳入回归
- `@oh-my-pi/*` 依赖锁步升级 17.3.5 → 18.1.17（pi-natives 兼容补丁同步更新，补丁与 postinstall 两条轨道都保留）；`THIRD_PARTY_NOTICES.md` 同步（hashline 不再 vendored，新增夹具来源声明）
- notebook 解码改用引擎自身 codec（`pi-natives` 的 `notebookToEditableText`）：read 铸的 tag 与引擎校验活文件跑**同一份代码**，一致性由结构保证，删除第二套 TS 渲染器。**良构 notebook 逐字节等价；畸形 notebook 的行为改为与引擎一致**（此前两边会分歧，分歧即"标签永远校验不过"），已知收窄见下
- presets：plan-mode 提示词与官方对齐

### Fixed

- 修复 hashline 编辑 `.ipynb` **必然失败**：引擎已把 notebook 序列化为 nbformat JSON 再交给宿主，写盘腿却又序列化一次，把 JSON 当可编辑文本解析 → 每次编辑报 `Invalid notebook editable representation`；现在逐字落引擎给的最终字节（对齐上游宿主）
- 修复带 UTF-8 BOM 的 `.ipynb` 在 read 侧报 `Invalid JSON in notebook`（引擎本可正常编辑该文件）
- 恢复多文件补丁部分落盘时的诊断：写盘通道拒绝第 2 个文件时，错误里重新带上 `Sections already written: a.ts.`，模型不再可能把整条补丁重发而重复应用
- 修复 `Bun.which` 缺失导致的 `TypeError: Bun.which is not a function`（pi-utils `$which` 每次调用必抛，找不到命令时本应返回 `null`）；同时修 `Bun.hash` 忽略 `seed` 导致的缓存键塌缩

### 已知收窄（畸形 notebook，均为"向引擎对齐"的副作用）

- `source` 含非字符串元素时，引擎侧投影会静默丢弃这些元素（旧 TS 渲染器会拼成 `"a5"`、`[["a"]]` 会保留 `a`）——这类畸形 cell 在 read 中显示为空，但仍可正常编辑
- 含孤立代理项（lone surrogate）的 notebook JSON：旧渲染器可读，新解码器（serde_json）拒绝并报 `Invalid JSON in notebook`
- 编码半（`readNotebookDocument` / `serializeEditedNotebookText`，服务 patch/replace/write 三条 DSH 自有路径）仍走 V8 `JSON.parse`，严格度与解码腿不同；该半随后续模式迁到 Rust 引擎一并删除

[对比 0.1.6](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.6...tool-plus-v0.1.7-beta.0)

## [0.1.6] - 2026-09-10

### Changed

- dsh 依赖升级到 0.1.5-rc.1（22 个 `@deepseek-ai/dsh-*` 包全部精确锁定），并新增 dsh-brand / dsh-invariants 直接依赖以规避 pnpm 对同版本 peer 依赖的预发布版本解析问题；peerDependencies 同步对齐到 0.1.5-rc.1，传递依赖 dsh-attachment / dsh-fs / dsh-sandbox 随之升至 0.1.5-rc.1
- 预设与官方 0.1.5-rc.1 对齐：persona 改为 prefix/suffix 结构（`You are a coding agent powered by the {{model}} model.` + `Your working directory is {{cwd}}.`），新增 command-goal 工具行与 present 工具（`@deepseek-ai/dsh-tool-present`），tool-subagent 开启模型选择设置
- PTC 预设：tool-workflow 默认禁用，tool-presentation 输出模式改为 `ptc`

[对比 0.1.5](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.5...tool-plus-v0.1.6)

## [0.1.5] - 2026-09-09

### Fixed

- 修复安全 rm 删除失败时提示毫无信息量的问题：底层回收站程序失败时只输出 `Command failed: <exe> <args>`，原因被黑盒吞掉；现在 Windows 上删除失败会先对目标做一次改名探测，按系统真实回答分类报错——文件被占用时提示 `file is locked or cannot be moved by this process (close programs using it and retry)`，权限不足时提示 `permission denied (read-only file or restricted directory)`，目标已被其他进程删除时视为删除成功不再报错
- 非 Windows 平台删除失败保持原有报错方式不变

[对比 0.1.4](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.4...tool-plus-v0.1.5)

## [0.1.4] - 2026-09-08

### Fixed

- 修复 bash 工具无法识别 Git Bash 风格路径的问题：以 `cd /d/code/... && …` 开头的命令或给 `workdir` 传 `/d/...` 路径时，Windows 下会被错误解析为 `D:\d\...`（把 `/d` 当成盘根下的子目录），导致切换到错误目录或报出晦涩的 "Failed to set cwd"；现在按 Git Bash 语义正确解析为 `D:\code\...`，并兼容 `/mnt/d/...` 写法与输入中误带的 `:` 前缀
- 工作目录不存在或指向文件时，现在直接报出清晰错误（`Working directory does not exist: ...` / `Working directory is not a directory: ...`），不再依赖 shell 侧的晦涩报错
- 修复安全 rm 误删隐患：在 bash 里执行 `rm /d/...`（Git Bash 风格路径）时，删除目标会被错误解析到 `<当前盘>:\d\...` 目录，若该目录恰好存在同名文件会被静默移入回收站；现在先转换为原生路径再删除，`-v` 输出与错误信息保留输入时的原样写法

[对比 0.1.3](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.3...tool-plus-v0.1.4)

## [0.1.3] - 2026-09-07

### Fixed

- 修复 minimizer 压缩后模型看不到原文提示的问题：后台任务路径（autoBackground 主力路径）组装完成结果时漏传 `minimized` 字段，导致 `[output minimized...]` 提示整条缺失、压缩前原文虽已落盘但模型无法得知路径；现与前台 `buildForeground` 对齐补上该字段
- 前台 fallback 路径的 `executeBash` 补传 `onMinimizedSave`，压缩发生时同样把原文写入 spill 文件并通过提示暴露路径，两条路径行为一致
- 新增 `background-minimized-notice.spec.ts` 回归测试，锁定 completion 结果携带 `minimized` 与 `originalSpillPath`

[对比 0.1.2-rc.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.2-rc.1...tool-plus-v0.1.3)

## [0.1.2-rc.1] - 2026-09-03

### Changed

- dsh 依赖升级到 0.1.2-rc.1 并全部改为精确锁定版本（不再使用 `^`）：dsh-* 0.1.2-rc.1、cordis 4.0.2、schemastery 3.18.2
- 移除已随 dsh 0.1.2-rc.1 删除的 dsh-client-runtime 依赖，客户端类型迁移到 dsh-client-ui-settings / dsh-client-ui-renderer
- 适配 dsh 0.1.2-rc.1 API 变更：设置注册改用 `ctx.settings.installSection`、连接 RPC 处理器改为两参签名、`CallId` 更名 `ToolCallId`
- 版本号与 dsh 对齐（0.1.2-rc.1），npm `latest` 标签指向该版本，`dsh plugin add` 默认安装与 dsh 匹配
- README 适用版本说明更新

[对比 0.1.2](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.2...tool-plus-v0.1.2-rc.1)

## [0.1.2] - 2026-09-01

### Added

- grep/glob 搜索默认值开关：大小写敏感、跳过被忽略文件、包含隐藏文件均可配置（未显式传参时按设置生效，显式传参始终优先）
- 恢复 Glob 工具设置页（此前因无配置项被移除）

### Fixed

- 修复安全 rm 默认不生效的问题：后台任务路径调用执行器时漏传安全 rm 开关，导致日常命令（自动后台化）从不注入 rm 重定义，只有保存设置触发验证时才生效；现已与前台路径对齐，默认开启即生效
- 修复安全 rm 注入被共享脚本文件污染的问题：注入改为直接内联进会话快照，不再生成独立的 rm-safe 脚本文件，消除不同安装路径实例与测试进程互相覆盖的隐患

### Changed

- README 增加设置面板（Bash 工具页）截图
- 设置项文案改为自然表述（grep 匹配上下文、截断单位、已见行守卫等）

[对比 0.1.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.1...tool-plus-v0.1.2)

## [0.1.2-beta.1] - 2026-09-01

### Changed

- 安全 rm 注入改为直接内联进会话快照：不再生成独立的 rm-safe 脚本文件，消除跨进程共享缓存互相覆盖的隐患（不同安装路径的实例、测试进程曾会把共享脚本重写成无效路径，导致 rm 报错）

[对比 beta.0](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.2-beta.0...tool-plus-v0.1.2-beta.1)

## [0.1.2-beta.0] - 2026-09-01

### Added

- grep/glob 搜索默认值开关：大小写敏感、跳过被忽略文件、包含隐藏文件均可配置（未显式传参时按设置生效，显式传参始终优先）
- 恢复 Glob 工具设置页（此前因无配置项被移除）

### Fixed

- 修复安全 rm 默认不生效的问题：后台任务路径调用执行器时漏传安全 rm 开关，导致日常命令（自动后台化）从不注入 rm 重定义，只有保存设置触发验证时才生效；现已与前台路径对齐，默认开启即生效

### Changed

- README 增加设置面板（Bash 工具页）截图

[对比 0.1.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.1...tool-plus-v0.1.2-beta.0)

## [0.1.1] - 2026-08-31

### Added

- 安全删除（安全 rm）：`rm` 默认把文件移入系统回收站而非永久删除，误删可恢复；需要真删时用 `command rm`
- 安全 rm 注入状态验证：在设置中开启安全 rm 并保存时，自动测试注入是否生效，并以提示框告知结果（成功或失败原因）

### Changed

- 正式版发布（移除 beta 标记）
- 「rm 进回收站」更名为「安全 rm」
- README 增加安全删除说明与项目徽标

### Fixed

- 修复设置行整行可点导致误触开关/下拉的问题

[对比 beta.7](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.7...tool-plus-v0.1.1)

## [0.1.0-beta.7] - 2026-08-31

### Changed

- 设置面板 Tool Plus 页视觉升级：工具切换标签改为下划线样式，切换时下划线平滑滑动；各工具的配置项改为分组卡片展示，层次更清晰
- 设置项操作更顺手：整行点击即可切换开关、展开下拉、聚焦数字输入框
- 保存与放弃修改按钮固定在面板底部，内容较长时无需滚到底即可操作

### Fixed

- 修复设置页标题、标签与选项挤在一起的问题（页面布局样式此前未生效）
- 修复切换工具标签时下划线指示器无滑动动画的问题

[对比 beta.6](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.6...tool-plus-v0.1.0-beta.7)

## [0.1.0-beta.6] - 2026-08-30

### Added

- 抓取网页内容时支持现代 SPA 网站（如 excalidraw.com）：这类页面的正文由 JavaScript 动态加载，此前只能抓到空壳，现在会自动借助本机浏览器渲染完整内容后再抓取
- 设置面板新增「探测浏览器」按钮，可一键查看本机可用的浏览器（Chrome / Edge / Chromium）

### Changed

- 网页抓取能力整体增强（详见 Added）

### Fixed

- 修复浏览器渲染进程空闲时未及时释放的问题，长时间使用不再持续占用内存

[对比 beta.5](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.5...tool-plus-v0.1.0-beta.6)

## [0.1.0-beta.5] - 2026-08-29

### Fixed

- 修复插件包体积过大导致部分镜像源无法同步、安装失败的问题

[对比 beta.4](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.4...tool-plus-v0.1.0-beta.5)

## [0.1.0-beta.4] - 2026-08-29

### Changed

- 多项功能修复与稳定性提升，补齐测试覆盖
- 提示词渲染改用官方引擎，兼容性更稳
- 命令拦截默认开启

### Removed

- 清理实验性目录 tool-plus-lab

[对比 beta.3](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.3...tool-plus-v0.1.0-beta.4)

## [0.1.0-beta.3] - 2026-08-28

### Added

- 新增网页内图片直读，超大图自动缩放
- README 中英双语版本与切换

### Fixed

- 图片读取细节与官方对齐：缩放后仍标注原图尺寸、超大图与 16-bit PNG 报错提示更清晰

[对比 beta.2](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.2...tool-plus-v0.1.0-beta.3)

## [0.1.0-beta.2] - 2026-08-28

### Changed

- 完善包元数据（keywords / repository），便于检索
- 发布源切换至 npm 官方源，安装更稳

[对比 beta.1](https://github.com/xiaoso456/dsh-tool-plus/compare/tool-plus-v0.1.0-beta.1...tool-plus-v0.1.0-beta.2)

## [0.1.0-beta.1] - 2026-08-27

### Added

- 首个 Beta 版本发布
- 核心能力：持久 bash、结构化 read、多模式 edit、原子 write、全文搜索、图像直读
- 预设拆分为独立可安装包，与主包同版本发布

[查看发布](https://github.com/xiaoso456/dsh-tool-plus/releases/tag/tool-plus-v0.1.0-beta.1)
