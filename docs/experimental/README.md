# 实验性功能

实验性功能的文档放这里（设计、实现落点、回退方式）。设置页「实验性」tab 常驻显示，
每个功能对应其中的一个控件，默认关闭为主；打开后才走对应实现，关掉立刻回到原有行为。

例外：`writeRetryEnabled` 默认开启，只在文件被占用时重试，不改成功路径。

| 文档 | 开关 | 默认 | 状态 |
|---|---|---|---|
| [write-backend.md](write-backend.md) | `writeBackend` | — | 已退役（只保留原始写入，DSH 写入通道已去掉） |
| [write-retry.md](write-retry.md) | `writeRetryEnabled` | 开 | 已实现 |
| [multi-edit-preflight.md](multi-edit-preflight.md) | `multiEditPreflight` | — | 已退役（OMP 19.6.0 原生 `EditSession` 全模式原子化） |
| [detailed-match-failure.md](detailed-match-failure.md) | `detailedMatchFailure` | — | 已退役（OMP 19.6.0 原生 `EditSession` 内置最近匹配诊断） |

## 已知限制

| 文档 | 状态 |
|---|---|
| [hashline-quote-folding.md](hashline-quote-folding.md) | 上游限制，所有编辑模式都受影响 |
