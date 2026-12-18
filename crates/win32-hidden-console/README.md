# @xiaoso/win32-hidden-console

Windows-only native helper for `@xiaoso/dsh-tool-plus`. It gives a GUI-subsystem host process a console without a window once at startup, so console-subsystem children inherit it instead of opening their own visible windows.

```js
const { hideHostConsole } = require('@xiaoso/win32-hidden-console')
hideHostConsole() // 'allocated' | 'console-present' | 'alloc-failed'
```

## How it works

- Windows 11 24H2 / Server 2025 and later: calls `AllocConsoleWithOptions(ALLOC_CONSOLE_MODE_NO_WINDOW)`, so the console is created without a window at all.
- Older Windows: launches a short-lived `cmd.exe` with `CREATE_NO_WINDOW`, attaches to its windowless console with `AttachConsole`, then lets the donor exit while the host keeps the console alive.
- Last resort if both fail: the classic `AllocConsole()` + `ShowWindow(SW_HIDE)` (this fallback can show one frame briefly).

- Idempotent: an existing console (including a windowless one) is left untouched and returns `console-present`.
- Console allocation or attachment redirects the host's standard handles; the helper saves and restores them so the host's stdio pipes stay intact.
- Never throws on Win32 failures; the return value is for logging only.
- Supports `win32-x64` and `win32-arm64` from the single package.
