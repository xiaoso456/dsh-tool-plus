<div align="center">
  <img width="160" src="assets/icon.png" alt="dsh tool plus icon"><br>
  <img width="240" src="assets/wordmark.png" alt="dsh tool plus">
</div>

<div align="center">

简体中文 | [English](./README.en.md)

</div>

<div align="center">

[![npm version](https://img.shields.io/npm/v/@xiaoso/dsh-tool-plus?logo=npm)](https://www.npmjs.com/package/@xiaoso/dsh-tool-plus)
[![License: MIT](https://img.shields.io/github/license/xiaoso456/dsh-tool-plus)](LICENSE)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-339933?logo=nodedotjs)](https://nodejs.org)
[![Platform](https://img.shields.io/badge/platform-windows%20%7C%20macos%20%7C%20linux-lightgrey)]()

</div>

DeepSeek Harness 基础工具增强，内核移植自 [Oh My Pi](https://github.com/can1357/oh-my-pi)。用内置的 bash 取代 PowerShell，并提供结构化 read、多模式 edit、write、全文搜索、图像直读和安全删除；还支持异步预压缩：摘要在后台提前写好，长对话一般不用停下来等。

装好后选用它带的[两个预设](#预设)，官方的 bash / pwsh / 文件 / 搜索工具就换成本插件的。

> ⚠️ **DSH 的「仅可查看」和「工作区内修改」对本插件不生效。**
> 本插件的 `bash`、`write`、`edit`、`ast_edit` 都能修改工作区以外的文件，也不会先弹出确认。

![dsh tool plus：Windows 上的 dsh 也能使用 bash 与常用 Linux 命令](./assets/hero.zh.png)

## 安装

> ⚠️ **首次安装和每次升级后，都要重启一次 dsh。**

### 环境要求

- **dsh**：`>=0.4.0-0 <0.5.0-0`（限 0.4.x，含 pre-release；接口可能变动）。还在用 dsh 0.3.x 的，只能装旧版 `@xiaoso/dsh-tool-plus@0.4.0-beta.7`，它不再更新
- **Node.js** `^24.22.3 || >=26.13.1`
- **Git for Windows**（推荐，非必需）：bash 由插件内置，不靠它运行；装了以后，内置命令之外的程序（如 `git`、`less`、`chmod`、`split`）会自动用它带的

### Web 端

```sh
dsh plugin --profile web add @xiaoso/dsh-tool-plus
```

### 桌面端

在插件页输入包名 `@xiaoso/dsh-tool-plus` 安装。

## 功能特性

### Shell

- **bash**：基于 Oh My Pi `omp-shell`（兼容大部分 Bash 5.3 语法），内置 `ls`、`grep`、`sed`、`awk`、`perl`、`jq`、`strings` 等常用工具，不依赖系统里的同名程序
  - 系统没有 `zip`、`unzip`、`tree`、`bc`、`gzip`、`xz`、`zstd` 等 21 条命令时自动补上，不覆盖你自己装的（[清单](docs/shell-commands/README.md)）
  - 工作目录跟随 `cd` 跨调用保持
  - 冗长日志（git/npm/cargo…）自动压缩；超长输出只留头尾，完整内容落盘可回读
  - 长命令自动转后台；模型可以指定关键字，后台输出里一出现就收到通知
  - `cmd &` 留在后台的命令也能查看输出、停止，跑完自动通知模型
  - 可选拦截 `cat`、`grep`、`find`、`sed -i`，引导模型改用专用工具（默认关闭）
- **安全删除**：`rm` 默认把文件移进系统回收站，误删可恢复；要真删用 `command rm`

### 文件

- **read**：按行区间读（`:N-M`、`:raw`、多区间）
  - 大代码文件默认给结构摘要，细节按需展开
  - zip/tar、SQLite、notebook、PDF、Office（docx / xlsx / pptx）直接读
  - PNG / JPEG / WebP / GIF 图片直读，超大图自动缩放；扫描版 PDF 可以把一页读成图片
  - 可抓网页（含页内图片），SPA 站点改用本机浏览器渲染后再抓
- **write**：新建或覆盖文件
- **edit**：replace 默认，另支持 patch / apply_patch / hashline / sloppy 共 5 种模式；唯一性校验、空白模糊匹配

### 搜索

- **grep / glob**：全文搜索与文件名匹配；mtime 排序、上下文行、忽略规则可配置
- **ast_grep / ast_edit**（可选）：基于语法树的结构化搜索与重写，设置里开启；`ast_edit` 先给模型看预览，确认后才写入

### 对话压缩（可选）

长对话快放不下时，把较早的内容压缩掉再接着聊，代替官方压缩。默认关闭，在 设置 → Tool Plus → 压缩 打开。

- **后台写摘要，对话接着走**：快到触发位置时先在后台写好，到点直接换上，一般不用停下来等
- **三种方法**按顺序尝试，前一个失败就用下一个；顺序可调，也可以单独关掉

  | 方法 | 做法 | 调用模型 |
  |---|---|---|
  | 交接文档（`handoff`） | 模型接着当前对话，写一份目标、进展和下一步 | 是，当前会话的模型 |
  | 独立摘要（`soft`） | 另发请求，把较早的对话写成摘要 | 是，可单独指定 |
  | 移出旧输出（`shake`） | 旧的长工具输出移到文件，对话里只留简短说明 | 否 |

- **附上完整历史的位置**：压缩时在摘要末尾写上会话日志文件的路径和搜索命令，模型发现缺细节时可以用 bash 搜索这个文件，找回原文；默认打开，可以关掉
- **清理重复读取**：同一个文件读过多次时，只保留最新一次的内容
- 触发位置、保留多少最近内容、失败后重试几次都可以改（[说明](docs/reference/compaction.md)）

## 使用

### 预设

| 预设 | 底座 | 说明 |
|---|---|---|
| **Tool Plus 标准增强版** | 官方 standard | 官方标准模式全部能力 + 文件/Shell 工具集换成本插件 |
| **Tool Plus PTC 增强版** | 官方 PTC（Code Mode） | 同上，但经 Code Mode 以 `run_code` 组合多步操作 |

装好插件后在预设列表里直接选。官方预设有更新，或者你改过这两个预设时，设置 → Tool Plus → 全局 → 预设 里会出现「更新」，点它换成最新版，更新前可以先看差异。升级后如果这里显示「加载失败」，也是点「更新」。

**其他预设也能用本插件的工具**，包括别的插件带来的和你自己写的（DSH 内置的不会改动，请直接用上面两个）：在同一页展开「其他预设也用本插件的工具」，打开对应的开关再保存。命令、文件、搜索工具和压缩会换成本插件的，其余不变；关掉开关就恢复原样，你自己的改动会保留。

**这两个预设里的官方工具可以关掉**：在「预设」下面的「官方工具」里，每种工具一个开关，列表按当前运行的 DSH 版本显示。定时任务和插件管理默认关闭，因为它们的说明很长，每次请求能少占 token：PTC 增强版约 7,000，标准增强版约 1,600；要让模型建定时任务或装插件，打开即可。改动用于新会话。

改过预设后，新会话直接生效；已打开的会话要重启 DSH 才会换上。

### 设置

都在 设置 → Tool Plus 里；在 插件 → Oh My Pi 工具增强 的「设置」标签里也能改，两处是同一份：

- **命令面板**（Bash → 命令）：列出 bash 里能跑的每条命令及其来源，可逐条改用插件内建、系统程序或自选的可执行文件；改完对新开的 shell 生效
- **Shell 初始化**（Bash → Shell 初始化）：每次创建 shell 时执行的脚本，可编辑、试运行、恢复默认
- **压缩**：对两个 Tool Plus 预设和你打开了开关的其他预设生效；有预设还在用官方压缩时，这里会提示到「预设」里点「修复」

## 性能

用 0.3.0 测试版实测：明显的 token 收益只在 Muse 标准模式（−18.6%）；Muse PTC 持平，DeepSeek 标准/PTC 略升；四种组合的结束上下文都更短。0.4 尚未重测。

完整表格与组内对比见 [性能与对比](docs/benchmark/performance.md)。

## 注意事项

- 不提供单独的 `pwsh` 工具：shell 场景由功能更全的 `bash` 统一承担
- **bash 的状态保持**：一个会话的命令共用一个 Shell，工作目录、`export` 的变量、别名与函数都跨调用保留；会话之间互不影响，会话关闭或 DSH 重启后从头开始。同时跑几条命令，或有命令还在后台时，新命令用这个 Shell 的副本，跑完把新设的带回来。打开「用 bash -c 包裹命令」后，命令里设的变量、别名与函数不保留
- 命令面板里把某条命令指错了：在同一处改回来，或删掉 `$DSH_HOME/tool-plus/commands.json` 回到默认

**安全 rm 删掉的文件进系统回收站**，各平台的落点与可见性：

| | Windows | macOS | Linux |
|---|---|---|---|
| **落点** | 回收站 | 废纸篓 `~/.Trash` | `$XDG_DATA_HOME/Trash`；默认 `~/.local/share/Trash` |
| **跨卷 / 外接盘** | 该卷回收站 | 该卷 `.Trashes` | 该挂载点 `.Trash-<uid>` |
| **系统回收站可见** | 可见 | 可见 | 同卷可见；跨卷要打开该位置 |
| **文件名** | 原名 | 原名 | UUID，靠 `.trashinfo` 还原 |
| **放回原处** | 支持 | 支持 | 视文件管理器 |
| **实现** | Shell API | 系统 API | 第三方 XDG 实现 |
| **已知限制** | 网络盘无回收站 | 需 10.12+ | 部分桌面环境看不到，需到落点自行还原 |

## License

[MIT](LICENSE)，第三方组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
