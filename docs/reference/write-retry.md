# 写入重试（默认开启）

`write` 和 `edit` 直接写磁盘。文件正被其他程序占用时（杀毒软件、索引、编辑器），写入会失败，隔一会儿再写通常就好了。

## 什么时候重试

| 情况 | 错误 | 重试 |
|---|---|---|
| 写文本、删除时文件被占用 | EBUSY | 是 |
| 改写压缩包等整包文件时目标被占用（Windows） | 改名时报 EPERM 或 EACCES | 是 |
| 没有权限 | EPERM、EACCES | 否，重试只会晚一点报错 |
| 磁盘满等其他错误 | ENOSPC 等 | 否 |

整包文件先写同目录的临时文件再改名，改名失败时原文件没动过，所以重试是安全的。文本是原地写，每次重试都写完整内容。

## 规则

- `writeRetryEnabled` 默认开。`writeRetryCount` 默认 3，范围 0 到 10。
- 等待 50、150、400 毫秒，之后每次翻倍，最长 1 秒。默认的 3 次全失败时，多等约 0.6 秒。
- 取消之后不再写。
- 次数用完后抛出原来的错误，不改内容。
- 写成功时没有额外开销，出错后才会看错误类型。

## 实现

- `src/tools/bridge/write-retry.ts`：认错误、等待、取消。
- `src/tools/bridge/file-mutations.ts`：写入，外面套重试。
- `tests/unit/file-mutations.spec.ts`：哪些错误重试、次数、取消，以及 Windows 上真的占住文件再写。

原来的 DSH 写入通道会报 ReplaceFileW 1175 / 32，通道去掉后不会再出现，见 [write-backend.md](../experimental/write-backend.md)。
