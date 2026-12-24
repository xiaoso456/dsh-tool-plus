# AGENTS.md

面向 AI 助手与维护者的仓库须知。

## 项目

`@xiaoso/dsh-tool-plus`：DeepSeek Harness 基础工具增强——持久 bash、结构化 read、多模式 edit、原子 write、双引擎 grep/glob、图像直读，一个插件全覆盖（Oh My Pi 内核移植，可选 ast_grep/ast_edit）。

**主包是根包 `@xiaoso/dsh-tool-plus`**；另有一个 Windows-only 的可选 helper 包 `@xiaoso/win32-hidden-console`（见「Windows 隐藏控制台 helper」）。仓库里的 `presets/` 目录随根包的 `files` 一起发布，但**交付方式已改**：不再是"首次启动写目录"，而是两个补丁文件（`presets/tool-plus-{standard,ptc}.patch.yml`）挂在 `package.json` 的 `dsh.bundle.patch` 数组里，各插入一条 `@deepseek-ai/dsh-agent-preset` 声明行。装上插件即声明两个预设，**启动时零写入**。

| 包 | 目录 | 状态 |
|---|---|---|
| `@xiaoso/dsh-tool-plus` | 仓库根 | 主插件包 |
| `@xiaoso/win32-hidden-console` | `crates/win32-hidden-console/` | Windows-only 可选 helper，根包 `optionalDependencies` 引用 |
| `@xiaoso/dsh-tool-plus-presets` | `presets/` | **已退役**：不再发新版（旧版已 `npm deprecate`）；目录随根包发布，但已不是"模板目录"，而是生成出来的补丁文件 |

`publishConfig` 已配 `tag: latest` / `access: public`——发布直接落在 latest 标签，`dsh plugin add`（不带 tag）默认安装与 dsh 当前版本匹配。**发预发布必须显式带 tag**（如 `npm publish --tag beta`），否则会推到 latest，把 beta 塞给所有默认安装的用户。

## 预设（agent preset）——生成物，别手改

两个预设是**生成物**，源在 `presets/baseline/`：

```
presets/baseline/{standard,ptc}.patch.yml   ← 官方随附预设补丁的逐字节快照（对应我们 pin 的 dsh 版本）
src/presets/rebase.ts                       ← delta 的唯一定义；设置页的「更新」在运行时用的也是它
scripts/build-preset-patches.mjs            ← 拿 delta 套基线 → 生成下面两个文件
presets/tool-plus-{standard,ptc}.patch.yml  ← 生成物，入库，别手改
```

delta 只有五项，每一项都是有记录的产品决定：删 `tool-bash`/`tool-fs`/`tool-fs-search`（宿主面已由 `cordis.patch.yml` 接管，agent 面再挂一份会造成 per-session 影子实例）、强制 `tool-pwsh` 关闭、插一行文档用的 `tool-plus`（disabled）、压缩的两行换成本插件的模块（行 id 和配置不动；开关在设置页，关着时跑的就是官方代码，所以**不要**随开关增删行）、以及身份/顺序元数据。其余**逐项等于官方基线**——官方改包名、加行、收窄默认（如官方关掉某个默认工具）都会随基线继承。

**为什么这么做**：手抄副本已经害过一次——两个预设的 `delegation` group 里挂着 `@deepseek-ai/dsh-workflow-worker-thread`，而上游后来把它改名成 `dsh-workflow-ptc`，于是整份预设激活失败且无测试能发现。`tests/unit/preset-patches.spec.ts` 钉住两件事：生成物等于生成器重算的结果；去掉 delta 后逐行等于官方基线。

**升 dsh 版本时多一步**：把 `packages/bundle/web-app/presets/{standard,ptc}.patch.yml` 从新版本重新拷进 `presets/baseline/`，跑 `pnpm presets:build`，**逐条 review diff**（官方新增/删除的行是有意义的信号，别默默继承），再跑验证链。

**其他预设走 `src/presets/adopt.ts`**：设置页的开关把任意预设里官方的工具行关掉、压缩成对换成我们的，关掉开关就逐行还原。按**模块名**认行、走进 group，不按 id。所有预设是同一条规则：原预设 + 我们的改动（`plan.ts`）。覆盖是整份配置，写进去就和原预设脱钩，所以从没被改过的原预设写出去时末尾带一行指纹（`stamp.ts`）：对得上就是没人改过，可以直接换新或回到原样；对不上才逐行还原、更新前先问并备份。

**DSH 内置的预设不许改**：判定用宿主自己的 `isBuiltInPreset`（按声明里的 id 和名字，不抄名单），宿主侧对它们的「打开」和「更新」一律拒绝，设置页也不列。唯一例外是旧版本已经换过的：还列着，只能关掉还原。

**写路径不许自己实现**：用户改动通过 `ctx.configEditor.edit()` 写进 `<profile>/cordis.patch.yml`（按行 id `preset-<id>` 覆盖整份 `config`）。宿主的这层自带 profile 锁、HMR 串行、配置校验、原子写、失败回滚与更高优先级覆盖检查；**不要**再自己写原子写、备份文件或 profile 补丁解析——那是旧做法。

## 发布与推送（每次迭代照此走）

```sh
# 1. 版本自增（只操作根包）
pnpm version prerelease

# 2. 验证链
pnpm presets:check && pnpm typecheck && pnpm build && pnpm test

# 3. 更新 CHANGELOG.md：按 Keep a Changelog 为本次版本新增一节
#    （格式沿用历史版本：## [<ver>] - <日期> + Added/Changed/Fixed/Removed
#    + 对比链接），随本版变更一起提交；不更新不得发版

# 4. 提交 + 标签
git commit -am "release: tool-plus v<ver>"
git tag tool-plus-v<ver>

# 5. 推 git + 发 npm（正式版落 latest；预发布加 --tag beta）
git push && git push --tags        # 先推分支，再推标签（--tags 只推标签不推分支）
npm publish                        # 主包（含 cordis.patch.yml 与 presets/*.patch.yml）

# 6. 发 GitHub Release（手动，不用 workflow；notes 用 CHANGELOG 本节内容）
gh release create tool-plus-v<ver> --title "v<ver>" --notes-file <notes 文件>
```

发布标签：dsh npm `latest` 与 `next` 经常错开，桌面端 app 自带的 dsh 还可能领先两者。pin 到非 `latest` 版本的插件版本只能发 `next`/`beta`——发 `latest` 会让所有默认安装的用户失去这个插件（较新的宿主会显式报 `incompatible-version` 并提示豁免命令，不再是无声跳过）。

## Windows 隐藏控制台 helper（`@xiaoso/win32-hidden-console`）

- 只读 win32 的独立可选包：Rust N-API crate 在 `crates/win32-hidden-console/`（导出 `hideHostConsole()`），`os: ["win32"]`，一个包内含 `bin/win32-x64/hidden-console.node` 与 `bin/win32-arm64/hidden-console.node`；根包 `optionalDependencies` 必须与 crate 版本一致（`tests/unit/packaging.spec.ts` 钉住）。
- 目标是给 DSH 桌面这类无控制台的 GUI 宿主补一个隐藏控制台，让 OMP 内部未加 `CREATE_NO_WINDOW` 的 `where git` 等 console 子进程继承它而不再开窗。分配策略：Windows 11 24H2 / Server 2025+ 用 `AllocConsoleWithOptions(ALLOC_CONSOLE_MODE_NO_WINDOW)`；旧系统用 `CREATE_NO_WINDOW` 的 `cmd.exe` 捐赠者 + `AttachConsole`；最后才退回 `AllocConsole` + `ShowWindow(SW_HIDE)`。所有路径都先存后还标准句柄，失败只返回状态不抛。
- 本机 x64 构建与单架构验证：`cargo build --release --manifest-path crates/win32-hidden-console/Cargo.toml --target x86_64-pc-windows-msvc`；把 `crates/win32-hidden-console/target/x86_64-pc-windows-msvc/release/win32_hidden_console.dll` 复制为 `build/win32-hidden-console-bins/win32-x64/hidden-console.node`，运行 `node scripts/build-win32-hidden-console-packages.mjs --allow-partial`，再把 `build/win32-hidden-console-npm/win32-hidden-console` junction 到 `node_modules/@xiaoso/win32-hidden-console`。`build/` 与 crate `target/` 都不入库。
- 完整双架构打包/发布由 `.github/workflows/win32-hidden-console.yml` 负责（tag `win32-hidden-console-v*` 或 workflow_dispatch）；helper 必须先于根包发版。本机手动发 npm 时按仓库约定加 `--registry=https://registry.npmjs.org/`。

## 端到端测试（真宿主 + 假供应商）

两层，照 pi 的 `packages/gateway/test/support/{harness,mock-openai}` 分层：

```
tests/support/mock-openai/   假 LLM 服务（套件本体）
  protocol.ts                纯函数帧构造，零 IO；格式事实来源是 pi-ai 的 openai-completions
  scenario.ts                场景模型：轮次由 match 谓词选、按首条 user 消息分桶
  server.ts                  node:http 薄 IO 层 + 请求记录 + /__mock/requests 调试端点
  cli.ts                     pnpm mock:llm 独立起服务
  scenarios/*.json           场景数据（<scratch> 占位符由调用方替换）
  mock-openai.spec.ts        自己的自检（进 pnpm test）
tests/support/harness/       驱动（把真 dsh 拉起来跑）
  support.ts                 路径、测试 profile 搭建、dsh 起停
  dsh-e2e.ts                 pnpm e2e      —— headless 跑完硬断言，退出码即结论
```

**为什么轮次用 `match` 谓词而不是计数器**：宿主会并发发**会话标题请求**，计数器会被它带偏。谓词看的是这次请求长什么样（`requestIndex` / `messageCount` / `toolResultContains` / `firstUserMessageContains`），再按首条 user 消息分桶——标题请求的"首条 user 消息"是那段标题生成提示词，天然和主对话分在两个队列，互不消耗。场景里另设一条 `match: { firstUserMessageContains: "Generate the session title" }` 的 `00-title` 轮次接住它。

**思考与工具卡片都要能看见**：推理走 OpenAI 的 `reasoning_content` 字段（`protocol.ts::reasoningChunk`）——pi-ai 只在这个字段非空时才产 `thinking_delta`，不发它界面上永远没有思考块；工具调用则要在 profile 补丁层里设 `ui-chat: { transcriptView: verbose }`，否则整轮会被折进「用时 N 秒」那一层。

断言从**假供应商侧收到的请求记录**里取（每一步的工具结果都在下一次请求的 `role: "tool"` 消息里），比解析 dsh 的 stdout 可靠。场景本身也带断言：最后一条轮次要求 `toolResultContains: "name + GREETING"`——读回的文件里没有这句就匹配不上，脚本耗尽直接 500。

前置：全局装了 dsh、本仓库已 `pnpm build`（profile 是指向仓库根的 junction，宿主直接加载 `lib/`）。测试 profile 落在 `$DSH_HOME/profiles/tool-plus-e2e`，由脚本幂等重建；`DSH_BIN` / `E2E_TIMEOUT_MS` 可覆盖。这套东西不进 npm 包（不在 `files` 里）。

### 浏览器通道（`e2e` 框架）

上面那套是仓库自带的驱动；这套把同一个假供应商接到 `e2e`（tester-army 的 e2e 框架）上，用真浏览器点真界面：`pnpm e2e:browser`（整个通道），`pnpm e2e:browser --grep-invert agent` 跳过唯一需要模型密钥的那条。**转发过滤参数不要写 `--`**——pnpm 会把 `--` 本身也塞给 e2e，框架直接报错；等价写法是 `pnpm exec e2e run --config e2e/e2e.config.ts --grep <pattern>`（配置在子目录，直接跑 CLI 必须显式给 `--config`，框架只会往**上层**目录找配置）。

```
e2e/e2e.config.ts            主配置；**配置所在目录即框架认定的项目根**，测试 glob、output、启动命令 cwd 全在 e2e/ 下
e2e/support/start-app.mjs    启动接线：隔离 DSH_HOME + 借开发者 profiles/node_modules 的 junction + 建测试 profile + 进程内假供应商 + 起 dsh web
e2e/support/app-endpoint.mjs 读启动接线发布的 JSON（带令牌地址 + 假供应商根）
e2e/tests/support/dsh-web.ts 管道：进到可输入状态、读假供应商请求记录、切主题
e2e/tests/*.e2e.ts           用例（`*.e2e.ts` 不在 `pnpm test` 的 include 里）
e2e/fixtures/tiny.png        图像用例的夹具，由启动接线的 `<fixtures>` 占位符替换
e2e/tsconfig.json            独立配置，不进主 tsconfig 的 include（主配置是产出配置：rootDir + declaration）
.agents/skills/e2e/          框架自带技能的逐字副本（源在 node_modules/e2e/skills/e2e/）：写用例前读它，别凭记忆
```

**带令牌地址只能运行时发布**：dsh web 每次启动生成**进程级随机**令牌放在 `?token=` 上（换一枚签名 cookie），配置期无从得知。所以 `app.url` 只写 `http://127.0.0.1:0` 让框架挑端口，`readyUrl` 打**不带令牌**的根（宿主对未认证索引请求回 401，落在框架认可的 200-499 里即就绪），带令牌的地址由启动接线写进 `%TEMP%/dsh-tool-plus-e2e/app-endpoint-<端口>.txt` 供测试读。认证走注入令牌，**不填任何凭据表单**——填了框架会扣留截图与模型视觉输入。

**多套剧本共用一个场景文件**：场景按首条 user 消息分桶、各桶 `requestIndex` 独立计数，所以不同用例只要首条消息带不同标记（`E2E-RUN` / `E2E-ERR` / `E2E-IMG`）就能共用 `tool-plus-all-tools.json` 而互不消耗。假供应商的 `mock-model` 声明了 `image` 模态——不声明的话 read 会判成非视觉路由、把图片 soft-refuse 成一段说明文字，图像路径根本走不到。

**设置页的开关真的会改会话工具面**（插件按配置热更新重注册工具），所以「关掉 `ast_grep` → 工具名从假供应商侧消失」是可断言的；保存落在测试 profile 的 `cordis.patch.yml`，而启动接线每轮重写那份文件，留不下跨轮脏状态。

**要处理的预设**（更新、修复）需要陈旧数据：`E2E_SEED_STALE=1 pnpm exec e2e run --config e2e/e2e.config.ts tests/presets.e2e.ts`，启动接线会造出四种状态。

产物落在 `e2e/.e2e/`（整体 gitignore，每次 run 重写）：`results/<用例>-<hash>/attempt-1/{screenshots,video,trace.md}` 加全局 `report.json` 与被测应用自己的 `logs/app.log`。截图标签一律用 ASCII——中文标签会被产物命名规则折成一串下划线，认不出是哪张。另用配置里的 `artifacts.store` 把**每个产物同时写一份**到 `docs/e2e-evidence/`（同样 gitignore，路径与 `.e2e` 下一一对应）：`.e2e/` 那份每次重写，这份是留给人回看的稳定副本。

**分工**（别以为一条通道能全替）：整页长转录（拉高视口再拍）、轨迹页、录像、页面报错计失败都在这条通道；**宿主进程退出码**与 **headless 宿主形态**只在 `pnpm e2e` 里。老的 `pnpm e2e:web` 已退役，它的能力（整页截图、轨迹页、欢迎层兜底、显式切预设、页面报错计失败、稳定产物目录）已全部被这条通道吸收。

## 改动守则

- `refs/oh-my-pi/` 是干净的上游对照克隆，只读不动；需要对照某个版本时单独取 tag（`git fetch --depth=1 origin refs/tags/<tag>:refs/tags/<tag>`），用 `git show <tag>:<path>` 读源文件，勿 checkout——依赖 pin 以 `package.json` 为准。**hashline 不再 vendored**：上游删除了 TS `packages/hashline`、把编辑引擎重写为 Rust `crates/pi-edit`（经 `@oh-my-pi/pi-natives` 暴露），我们只留 `src/tools/omp/edit/hashline-format.ts`（拼 `[path#tag]` 头和行号，全部转调原生函数）；`_raw_omp/` 等其余移植件的逐字审计基准是其来源 tag（历史结论见 `docs/archive/second-impl-audit.md`），其余工具按 refs 当前 checkout 对照
- **引擎与宿主只在 `src/tools/bridge/` 相接**：`src/tools/omp/` 是移植来的引擎，不得 import cordis 或任何 `@deepseek-ai/dsh-*`；各工具的 `adapter/` 只做「DSH 参数 → 引擎入参 → DSH 结果」。会话状态（编辑快照、冲突登记）由 `bridge/session.ts` 按会话**引用持有**，不要每次调用拷进拷出——那会让并行调用互相覆盖。引擎的 `execute(params, signal)` 不带 OMP 宿主才有的参数，也没有内部协议（`artifact://`、`local://` 等）：`path-utils.ts::assertFilesystemPath` 统一拒绝。
- **改用户文件只有一个出口**：写、删、移动、归档与 notebook 的整包写入都走 `FileMutations`（接口 `omp/tools/file-mutations.ts`，宿主实现 `bridge/file-mutations.ts`）。`ast_edit` 和 SQLite 由引擎原地写，动手前先过 `admitInPlace`。沙箱暂不支持，口子是可选的 `MutationPolicy`，默认直通宿主。
- **引擎拥有序列化，宿主只落字节**：`EditWriteRequest.content` 已是最终字节序列（notebook 的 nbformat JSON 由 Rust 生成），`omp/edit/native-writer.ts` 必须逐字落盘。notebook 的解码也只用引擎自己的 `notebookToEditableText`；read 铸 hashline tag 与引擎校验活文件走同一份代码，**不要**再写第二套渲染器或编码器。
- **网页读取由原生 `Reader` 驱动**：抓什么、怎么转 Markdown、站点 API、反爬判断都在 Rust 里，TS 只执行它要的请求（`omp/web/{read,http-session,browse}.ts`）。**不要**再加 TS 站点抓取器。内网和本机地址不得发给第三方读取服务：由 `read.ts` 在执行每一步时按 `public-host.ts::isPublicUrl` 判断，跳转之后的地址也算。
- **OMP 提示词保持上游原文**：DSH 的出入写在各适配器的 `renderOmpPrompt(md, { adapt })` 里。上游改了那句话会直接抛错，升级时照着改，别改成静默替换。
- **直连官方 `@oh-my-pi/pi-natives`**：自建原生包、`vendor/oh-my-pi/` 补丁链与 vendored 加载器都已退役。构建把它的 JS 加载器**打进产物**（`tsdown.config.ts` 的 `alwaysBundle`），平台 `.node` 仍从官方 npm 包解析；**不要再引入运行时自愈**（postinstall 改写、启动期 bootstrap 已删）。Windows 隐藏控制台（`src/host/win32-console.ts`）与它无关，按需加载独立可选包，缺失时静默降级。
- **一次 bash 运行只有一条路**：前台、后台、自动转后台都走 `tools/bash/run.ts::runBash`，输出形状、超时口径只在那里定。会影响 shell 本身的设置（选哪个 shell、初始化脚本、命令覆盖、安全 `rm`、兜底命令）从 `shellOptions(config)` 取，最后变成 `getOrCreateSnapshot` 的 `additions`——它同时是缓存键，所以改设置立刻生效；命令面板和状态探测也必须用同一份 `shellOptions`，否则面板说的和工具做的不是一回事。
- **压缩行为以上游为准**：`src/compaction/` 的触发、切点、回退、后台写摘要都照 OMP 19.6.0，**不要加自己的规则**；想改的做成设置，默认值和上游不同要写进 `docs/reference/compaction.md`。`core/` 不认识宿主，`dsh/` 不含上游规则。引擎继承官方的 `BasicCompactionEngine`，锁、提交、超长重试和 `/compact` 都是官方代码；开关每次用到时现读。宿主通过 cordis 代理调用引擎，类里不能用 `#private` 字段。
- **`@oh-my-pi/pi-agent-core` 只在构建时用**：它是 devDependency，`shake`/`pruning` 两个模块打进产物，运行时不解析它。不要引用它的 `compaction.ts`，会把整个模型供应商目录带进来（6 MB 以上）。
- **加一个设置**：在 `src/config/fields.ts` 加一条，再在 `src/client/locales.ts` 加中英文案，schema、类型、默认值、面板都会跟着有。引擎要读它，就在 `bridge/settings.ts` 的键名表里登记，引擎不直接认识我们的字段名。
- **设置页的外观只有一份**：按钮、输入框、图标按钮、提示文字、状态点和「原位确认」都从 `src/client/controls.tsx` 取，悬浮说明用 `tooltip.tsx`；弹窗、标签、分段选择、成功提示用宿主的 `Modal`、`Tag`、`SegmentedControl`、`Toast`。不要在各面板里再写一套，也不要方框套方框：卡片里的控件只有灰底、没有边框，只有代码和终端输出才另起底色。
- **加一个设置页接口**：契约（端点名、请求和返回类型）放 `src/rpc/<功能>.ts`，两端都从那里取；宿主侧写成端点表 `src/host/rpc/<功能>.ts`，在 `src/index.ts` 里合进同一条路由。鉴权、信封、请求体上限只在 `host/rpc/route.ts`，不要另开路由。
- **测试写在功能上，不写在实现上**：用例走工具或接口的真实入口（`tests/support/plugin-host.ts` 起整套插件，`tool-fixtures.ts` 给单个工具），同类情况用表驱动。不要逐字钉文案、源码文本或导出个数；改坏代码时会红、换种写法时不红，才值得留。
- **Windows 路径先看契约**：改外部命令路径归一化或 `/tmp` 映射前，先读 `docs/reference/windows-paths.md`。输入接受原生、`/c/`、`/mnt/c/`，输出保持原生。
- 改动源码后必须跑完第 2 步验证链再交付

## 内置与兜底 shell 命令

- **内建命令**：OMP v19.6.0 的 `omp-shell` 原生内建了常用 POSIX / GNU 工具（含 `awk`、`perl`、`sed`、`grep`、`jq`、`strings` 等）。名单问原生的 `shellBuiltins()`，不要手抄。它们**不是** bash 内建，`enable -n` 关不掉；命令面板选“系统版本”时靠同名函数转发到 PATH 上的程序。
- **独立兜底多调用 CLI（`crates/dsh-cmds/`）**：原 18 条自建命令（`bc`、`envsubst`、`free`、`gunzip`、`gzip`、`hd`、`hexdump`、`rev`、`tree`、`unxz`、`unzstd`、`uuidgen`、`xz`、`xzcat`、`zcat`、`zip`、`zstd`、`zstdcat`）已解耦抽离为独立 Rust crate，与 `@oh-my-pi/pi-natives` 零耦合，经 `.github/workflows/dsh-cmds.yml` + `scripts/build-dsh-cmds-packages.mjs` 打成单个跨平台 npm 包（`@xiaoso/dsh-tool-plus-cmds`，内嵌 6 平台 `bin/<platform>-<arch>/dsh-cmds(.exe)`，零 `postinstall`）分发。
- **Shell 兜底注入（`src/tools/bash/dsh-cmds.ts`）**：通过 shell snapshot 仅在 `command -v <cmd>` 缺失（及 Windows `system32/tree.com`）时定义同名转发函数；不覆盖用户自装工具，且优先级低于命令面板的自定义覆盖（`commandOverridesSnippet`）。`docs/shell-commands/` 保留为命令行为参考文档。

## 代码要求

始终以干净、模块化、高内聚、低耦合的方式构建代码，并采用适当的架构和关注点分离。永远不要仅仅因为我要求就简单地拼凑一个功能。如果你找不到一种自然的方式来构建它，你应该建议进行重构以使整个系统更加干净，请提前停止工作并说明情况。
