//! 把宿主的控制台窗口变成不可见，让 console 子进程继承它而不再各自新建窗口。
//!
//! WHY：桌面端宿主是 GUI 子系统镜像（`DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1`），
//! Windows 从不给它分配控制台；父进程没有控制台时，`console` 子系统子进程会**新建**一个，
//! 而默认终端是 Windows Terminal —— 于是每条命令闪一个窗口。宿主拥有一个隐藏控制台之后，
//! 子进程只是继承，不再新建。
//!
//! 策略（按优先级）：
//! 1. Windows 11 24H2 / Server 2025 起：`AllocConsoleWithOptions(ALLOC_CONSOLE_MODE_NO_WINDOW)`，
//!    控制台对象从一开始就没有窗口，不会先显示再隐藏。
//! 2. 旧系统：用 `CREATE_NO_WINDOW` 启动一个 `cmd.exe` 捐赠者，它拥有无窗口控制台；
//!    宿主 `AttachConsole(捐赠者 pid)` 后结束捐赠者，控制台由宿主继续持有。
//! 3. 最后兜底：旧版 `AllocConsole()` + `ShowWindow(SW_HIDE)`（可能有一帧可见，只在前两条失败时用）。
//!
//! 三条硬约束：只在 win32 生效；宿主已有控制台（包括无窗口控制台）时零副作用；
//! 分配或附加会把标准句柄重指到控制台，而宿主的 stdio 是启动方给的 pipe，所以必须先存后还。
//! 任何失败只降级不抛 —— 这段代码在插件启动路径上，不能因为拿不到控制台就让整个插件起不来。

use napi_derive::napi;

/// 安装结果，与 JS 侧日志词汇一致。
#[napi(js_name = "hideHostConsole")]
pub fn hide_host_console() -> String {
    #[cfg(target_os = "windows")]
    {
        windows::hide()
    }
    #[cfg(not(target_os = "windows"))]
    {
        "not-windows".to_string()
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use std::io::{BufRead, BufReader};
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

    use windows_sys::Win32::{
        Foundation::HANDLE,
        System::Console::{
            AllocConsole, AttachConsole, GetConsoleCP, GetConsoleWindow, GetStdHandle,
            STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, SetStdHandle,
        },
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::WindowsAndMessaging::{SW_HIDE, ShowWindow},
    };

    /// 三个标准句柄的 Win32 编号，顺序即存还顺序。
    const STD_HANDLES: [u32; 3] = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE];
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const ALLOC_CONSOLE_MODE_NO_WINDOW: i32 = 2;

    #[repr(C)]
    struct AllocConsoleOptions {
        mode: i32,
        use_show_window: i32,
        show_window: u16,
    }

    type AllocConsoleWithOptionsFn =
        unsafe extern "system" fn(*const AllocConsoleOptions, *mut i32) -> i32;

    pub fn hide() -> String {
        // 用 `GetConsoleCP` 而不是 `GetConsoleWindow` 判断「有没有控制台」：无窗口控制台
        // 和 ConPTY（Windows Terminal、VS Code、桌面端）下窗口句柄为 null，但控制台确实
        // 存在；只看窗口会把「已有控制台」误判成「没有」，接着分配失败。子进程会不会
        // 新建窗口，取决于控制台对象本身。
        // SAFETY: `GetConsoleCP` takes no parameters and returns 0 exactly when this
        // process has no console; any other value is the console's input code page.
        if unsafe { GetConsoleCP() } != 0 {
            return "console-present".to_string();
        }

        // 先存再分配：分配/附加会把标准句柄指向新控制台，而宿主的 stdio 是启动方给的
        // pipe，覆盖掉就再也回不来了。
        // SAFETY: `GetStdHandle` accepts any integer and returns either a valid handle or
        // `INVALID_HANDLE_VALUE`/`null`; both are stored and handed back verbatim.
        let saved: [HANDLE; 3] = unsafe {
            [
                GetStdHandle(STD_INPUT_HANDLE),
                GetStdHandle(STD_OUTPUT_HANDLE),
                GetStdHandle(STD_ERROR_HANDLE),
            ]
        };

        let outcome =
            if alloc_windowless_console() || attach_to_donor_console() || alloc_hidden_console() {
                "allocated"
            } else {
                "alloc-failed"
            };
        restore(&saved);
        outcome.to_string()
    }

    /// Windows 11 24H2 / Server 2025+：控制台从创建起就没有窗口。旧系统没有这个导出。
    fn alloc_windowless_console() -> bool {
        // SAFETY: kernel32 is always loaded in this process; the returned module handle is
        // valid for its lifetime.
        let module = unsafe { GetModuleHandleW(c"kernel32.dll".as_ptr().cast()) };
        if module.is_null() {
            return false;
        }
        // SAFETY: `module` is a live module handle and the name is a static NUL-terminated
        // string. A missing export is returned as `None`, which is the expected old-Windows path.
        let Some(proc) =
            (unsafe { GetProcAddress(module, c"AllocConsoleWithOptions".as_ptr().cast()) })
        else {
            return false;
        };
        // SAFETY: `AllocConsoleWithOptions` has the documented signature
        // `HRESULT (ALLOC_CONSOLE_OPTIONS*, ALLOC_CONSOLE_RESULT*)` and is only invoked when
        // the system exported it.
        let allocate: AllocConsoleWithOptionsFn = unsafe { std::mem::transmute(proc) };
        let options = AllocConsoleOptions {
            mode: ALLOC_CONSOLE_MODE_NO_WINDOW,
            use_show_window: 0,
            show_window: 0,
        };
        let mut result: i32 = 0;
        let hr = unsafe { allocate(&options, &mut result) };
        hr >= 0 && result != 0 && unsafe { GetConsoleCP() } != 0
    }

    /// 旧系统：`cmd.exe` 以 `CREATE_NO_WINDOW` 启动，拥有一个没有窗口的控制台；
    /// 宿主 `AttachConsole` 到它后结束捐赠者，控制台因宿主仍在而存活。
    fn attach_to_donor_console() -> bool {
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let shell = root.join("System32").join("cmd.exe");
        let mut child = match Command::new(shell)
            .args(["/d", "/q", "/k", "echo ready"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
        {
            Ok(child) => child,
            Err(_) => return false,
        };
        let attached = match child.stdout.take() {
            Some(stdout) => {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line) {
                        Ok(0) | Err(_) => break false,
                        Ok(_) if line.contains("ready") => {
                            // SAFETY: `child.id()` names the live donor process whose windowless
                            // console we attach to; AttachConsole is safe to call with a valid pid.
                            break unsafe { AttachConsole(child.id()) } != 0;
                        }
                        Ok(_) => {}
                    }
                }
            }
            None => false,
        };
        let _ = child.kill();
        let _ = child.wait();
        attached && unsafe { GetConsoleCP() } != 0
    }

    /// 最后兜底：旧系统且捐赠者也失败时，用旧版 `AllocConsole` + `SW_HIDE`。
    fn alloc_hidden_console() -> bool {
        // SAFETY: takes no parameters; a false return means allocation failed, reported not unwrapped.
        if unsafe { AllocConsole() } == 0 {
            return false;
        }
        // SAFETY: the process now owns the console allocated above, so this returns its
        // window (or null when the console has no window).
        let window = unsafe { GetConsoleWindow() };
        if !window.is_null() {
            // SAFETY: `window` is this process's console-window handle; SW_HIDE is a valid
            // nCmdShow. Failure only means the window stays visible.
            let _ = unsafe { ShowWindow(window, SW_HIDE) };
        }
        true
    }

    /// 把标准句柄还回去。
    fn restore(saved: &[HANDLE; 3]) {
        for (at, handle) in STD_HANDLES.iter().zip(saved.iter()) {
            // SAFETY: `*at` is one of the three StdHandle constants and `*handle` is either
            // the value `GetStdHandle` returned earlier or `INVALID_HANDLE_VALUE`; both are
            // accepted by `SetStdHandle`. The return value is intentionally ignored.
            let _ = unsafe { SetStdHandle(*at, *handle) };
        }
    }
}
