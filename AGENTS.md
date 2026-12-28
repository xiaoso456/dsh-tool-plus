# AGENTS.md

`@xiaoso/dsh-tool-plus`：DeepSeek Harness 的基础工具插件，内核移植自 Oh My Pi。

本文件只放规范。背景、历史和实现说明写在代码注释或 `docs/` 里。

## 代码要求

始终以干净、模块化、高内聚、低耦合的方式构建代码，并采用适当的架构和关注点分离。永远不要仅仅因为我要求就简单地拼凑一个功能。如果你找不到一种自然的方式来构建它，你应该建议进行重构以使整个系统更加干净，请提前停止工作并说明情况。

改动源码后，跑完验证链再交付：

```sh
pnpm presets:check && pnpm typecheck && pnpm build && pnpm test
```

## 架构

- **引擎与宿主只在 `src/tools/bridge/` 相接**：`src/tools/omp/` 不得 import cordis 或 `@deepseek-ai/dsh-*`；各工具的 `adapter/` 只做参数和结果的转换。
- **会话状态按引用持有**（`bridge/session.ts`），不要每次调用拷进拷出。
- **改用户文件只走 `FileMutations`**：直接写磁盘，不走 `ctx.fs`。从读原内容到写完都放在 `mutations.hold(文件, …)` 里。引擎原地改写的（`ast_edit`、SQLite）动手前先过 `admitInPlace`。
- **引擎给的内容逐字落盘**。notebook 解码只用引擎的 `notebookToEditableText`，不要再写渲染器或编码器。
- **SQLite 只在独立进程里跑**，走 `runSqlite`，不要在宿主里打开数据库：查询会占住线程，也无法中断。
- **不支持内部协议**（`artifact://`、`local://` 等），由 `assertFilesystemPath` 统一拒绝。
- **网页读取由原生 `Reader` 驱动**，不要加 TS 站点抓取器。内网和本机地址（包括跳转后的）不得发给第三方读取服务，用 `isPublicUrl` 判断。
- **bash 只有一条运行路径** `runBash`。影响 shell 的设置只从 `shellOptions(config)` 取，命令面板和状态探测也用它。
- **内建命令名单问 `shellBuiltins()`**，不要手抄。兜底命令是命令包目录里的硬链接，放在 `PATH` 最后（`dsh-cmds-install.ts`），不要在新建 shell 时逐个查找，也不得盖过用户自装的程序或命令面板的设置。
- **自带的 shell 命令以 Linux 为准，优先用现成的**：先看官方源码能否原样编入，再看 uutils、util-linux 等知名项目，都不合适才参照它们自己写；测试用例也先用它们的。不给上游代码打补丁。细则见 `docs/shell-commands/README.md` 的移植原则。
- **不做运行时自愈**：不用 `postinstall` 改写，不在启动时修补依赖。可选原生包缺失时静默降级。
- **`@oh-my-pi/pi-agent-core` 只在构建时用**，不要引用它的 `compaction.ts`。
- **改 Windows 路径或 `/tmp` 映射前**，先读 `docs/reference/windows-paths.md`。

## 跟随上游

- `refs/oh-my-pi/` 只读，不要 checkout；用 `git show <tag>:<path>` 对照，版本以 `package.json` 为准。
- 提示词保持上游原文，DSH 的出入写在 `renderOmpPrompt` 的 `adapt` 里。上游改了原句会抛错，照着改，不要改成静默替换。
- 压缩行为以上游为准，不要加自己的规则；想改的做成设置，默认值与上游不同的写进 `docs/reference/compaction.md`。
- `src/compaction/core/` 不认识宿主，`dsh/` 不含上游规则。引擎类里不能用 `#private` 字段。

## 设置页

- 加设置：`src/config/fields.ts` 加一条，`src/client/locales.ts` 加中英文案；引擎要读的，在 `bridge/settings.ts` 登记。
- 加接口：契约放 `src/rpc/<功能>.ts`，宿主侧写成端点表 `src/host/rpc/<功能>.ts`，合进同一条路由，不要另开。
- 控件从 `src/client/controls.tsx` 和 `tooltip.tsx` 取，弹窗、标签、分段选择、成功提示用宿主的，不要在面板里另写一套。
- 不要方框套方框：卡片里的控件只有灰底、没有边框，只有代码和终端输出另起底色。

## 预设

- `presets/tool-plus-*.patch.yml` 是生成物，不要手改。增量只在 `src/presets/rebase.ts` 定义，改完跑 `pnpm presets:build`。
- 压缩那两行不随开关增删。
- 不要改 DSH 内置的预设，用宿主的 `isBuiltInPreset` 判断，不要抄名单。
- 按模块名认行，不按行 id。
- 用户配置只通过 `ctx.configEditor.edit()` 改；启动时不写任何配置文件。
- 升级 dsh 版本时，把官方的 `packages/bundle/web-app/presets/{standard,ptc}.patch.yml` 拷进 `presets/baseline/`，跑 `pnpm presets:build`，逐条看完 diff 再继续。

## 测试

- 测功能，不测实现：走工具或接口的真实入口（`tests/support/plugin-host.ts`、`tool-fixtures.ts`），同类情况用表驱动。不要逐字钉文案、源码文本或导出个数。
- 真宿主测试需要全局装好 dsh，先 `pnpm build`，再跑 `pnpm e2e`（无界面）或 `pnpm e2e:browser`（浏览器）。
- 浏览器测试没有模型密钥时加 `--grep-invert agent`，过滤参数前不要写 `--`。测待处理的预设要设 `E2E_SEED_STALE=1`。
- 写浏览器用例前先读 `.agents/skills/e2e/`。截图标签只用 ASCII，不要填凭据表单。
- 断言取自假供应商收到的请求，不要解析 dsh 的输出。场景轮次用 `match` 选，不要用计数器。

## 发布

只有根包走下面的流程：

```sh
pnpm version prerelease                      # 自增版本
# 跑验证链；在 CHANGELOG.md 为新版本加一节，没写不得发版
git commit -am "release: tool-plus v<ver>"
git tag tool-plus-v<ver>
git push && git push --tags
npm publish                                  # 预发布必须加 --tag beta
gh release create tool-plus-v<ver> --title "v<ver>" --notes-file <本节内容>
```

- 不带 tag 会发到 `latest`，推给所有默认安装的用户。
- 对应的 dsh 不是 npm `latest` 版本时，只能发 `next` 或 `beta`。
- `@xiaoso/win32-hidden-console` 和 `@xiaoso/dsh-tool-plus-cmds` 由 `.github/workflows/` 里各自的流程发布，要先于根包；`optionalDependencies` 里的版本必须与它们一致。
- 不要再发 `@xiaoso/dsh-tool-plus-presets`。
