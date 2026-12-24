# 已退役的实验性功能

设置页的「实验性」页签已去掉，目前没有实验性功能。这里留着以前的设计记录。

| 文档 | 开关 | 退役原因 |
|---|---|---|
| [write-backend.md](write-backend.md) | `writeBackend` | 只保留直接写磁盘 |
| [multi-edit-preflight.md](multi-edit-preflight.md) | `multiEditPreflight` | OMP 19.6.0 的引擎已自带 |
| [detailed-match-failure.md](detailed-match-failure.md) | `detailedMatchFailure` | OMP 19.6.0 的引擎已自带 |

写入重试已转为正式设置，见 [write-retry.md](../reference/write-retry.md)。

## 已知限制

[hashline-quote-folding.md](hashline-quote-folding.md)：上游限制，所有编辑模式都受影响。
