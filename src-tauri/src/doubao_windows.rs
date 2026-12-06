//! Window policy for app-managed browser processes only. Browsers keep their
//! normal headed sessions while hidden; no cookies or tasks are moved.
use super::*;

#[cfg(windows)]
mod native {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, LazyLock, OnceLock,
    };
    type Hwnd = *mut std::ffi::c_void;
    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct Mouse {
        point: Point,
        data: u32,
        flags: u32,
        time: u32,
        extra: usize,
    }
    #[repr(C)]
    struct Key {
        key: u32,
        scan: u32,
        flags: u32,
        time: u32,
        extra: usize,
    }
    #[repr(C)]
    #[derive(Default)]
    struct Msg {
        hwnd: Hwnd,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        point: Point,
        private: u32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(callback: unsafe extern "system" fn(Hwnd, isize) -> i32, data: isize)
            -> i32;
        fn GetWindowThreadProcessId(hwnd: Hwnd, pid: *mut u32) -> u32;
        fn IsWindowVisible(hwnd: Hwnd) -> i32;
        fn GetClassNameW(hwnd: Hwnd, text: *mut u16, max: i32) -> i32;
        fn ShowWindow(hwnd: Hwnd, command: i32) -> i32;
        fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
        fn GetDpiForWindow(hwnd: Hwnd) -> u32;
        fn SetWindowPos(
            hwnd: Hwnd,
            after: Hwnd,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            flags: u32,
        ) -> i32;
        fn SetForegroundWindow(hwnd: Hwnd) -> i32;
        fn GetForegroundWindow() -> Hwnd;
        fn WindowFromPoint(point: Point) -> Hwnd;
        fn GetAncestor(hwnd: Hwnd, flags: u32) -> Hwnd;
        fn GetWindow(hwnd: Hwnd, command: u32) -> Hwnd;
        fn GetAsyncKeyState(key: i32) -> i16;
        fn SetWindowsHookExW(
            kind: i32,
            callback: unsafe extern "system" fn(i32, usize, isize) -> isize,
            module: Hwnd,
            thread: u32,
        ) -> Hwnd;
        fn CallNextHookEx(hook: Hwnd, code: i32, wparam: usize, lparam: isize) -> isize;
        fn PeekMessageW(msg: *mut Msg, hwnd: Hwnd, min: u32, max: u32, remove: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> Hwnd;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Hwnd;
        fn WaitForSingleObject(handle: Hwnd, timeout: u32) -> u32;
        fn CloseHandle(handle: Hwnd) -> i32;
    }

    struct Process(usize);
    impl Process {
        fn alive(&self) -> bool {
            unsafe { WaitForSingleObject(self.0 as Hwnd, 0) == 258 }
        }
    }
    impl Drop for Process {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0 as Hwnd);
            }
        }
    }

    #[derive(Clone)]
    struct Browser {
        pid: u32,
        endpoint: String,
        shown: bool,
        process: Arc<Process>,
    }
    static BROWSERS: LazyLock<Mutex<BTreeMap<PathBuf, Browser>>> =
        LazyLock::new(|| Mutex::new(BTreeMap::new()));
    static MONITOR: OnceLock<()> = OnceLock::new();
    static SUPPRESS_UP: AtomicBool = AtomicBool::new(false);
    static SUPPRESS_KEY: AtomicU32 = AtomicU32::new(0);

    unsafe extern "system" fn collect(hwnd: Hwnd, data: isize) -> i32 {
        let result = &mut *(data as *mut Vec<(usize, u32)>);
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut class = [0u16; 128];
        let len = GetClassNameW(hwnd, class.as_mut_ptr(), 128);
        if len > 0
            && String::from_utf16_lossy(&class[..len as usize]) == "Chrome_WidgetWin_1"
            && GetWindow(hwnd, 4).is_null()
        {
            result.push((hwnd as usize, pid));
        }
        1
    }
    fn windows() -> Vec<(usize, u32)> {
        let mut result = Vec::new();
        unsafe {
            EnumWindows(collect, &mut result as *mut _ as isize);
        }
        result
    }
    fn hide_pid(pid: u32) {
        for (hwnd, owner) in windows() {
            if owner == pid {
                unsafe {
                    ShowWindow(hwnd as Hwnd, 0);
                }
            }
        }
    }
    fn hide_on_close(hwnd: Hwnd) -> bool {
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut pid);
        }
        let Ok(mut browsers) = BROWSERS.try_lock() else {
            return false;
        };
        let Some(browser) = browsers
            .values_mut()
            .find(|b| b.pid == pid && b.shown && b.process.alive())
        else {
            return false;
        };
        browser.shown = false;
        drop(browsers);
        hide_pid(pid);
        true
    }
    unsafe extern "system" fn mouse_hook(code: i32, wparam: usize, lparam: isize) -> isize {
        if code >= 0 {
            if wparam == 0x0202 && SUPPRESS_UP.swap(false, Ordering::Relaxed) {
                return 1;
            }
            if wparam == 0x0201 {
                let mouse = &*(lparam as *const Mouse);
                let hwnd = GetAncestor(WindowFromPoint(mouse.point), 2);
                let mut rect = Rect::default();
                if GetWindowRect(hwnd, &mut rect) != 0 {
                    let scale = GetDpiForWindow(hwnd).max(96) as i32;
                    // Chromium draws its close button in the caption area.
                    if mouse.point.x >= rect.right - 46 * scale / 96
                        && mouse.point.x < rect.right
                        && mouse.point.y >= rect.top
                        && mouse.point.y < rect.top + 34 * scale / 96
                        && hide_on_close(hwnd)
                    {
                        SUPPRESS_UP.store(true, Ordering::Relaxed);
                        return 1;
                    }
                }
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }
    unsafe extern "system" fn key_hook(code: i32, wparam: usize, lparam: isize) -> isize {
        if code >= 0 {
            let key = &*(lparam as *const Key);
            if matches!(wparam, 0x0101 | 0x0105) && SUPPRESS_KEY.load(Ordering::Relaxed) == key.key
            {
                SUPPRESS_KEY.store(0, Ordering::Relaxed);
                return 1;
            }
            let closes_window = (key.key == 0x73 && key.flags & 0x20 != 0)
                || (key.key == 0x57 && GetAsyncKeyState(0x11) < 0 && GetAsyncKeyState(0x10) < 0);
            if matches!(wparam, 0x0100 | 0x0104)
                && closes_window
                && hide_on_close(GetForegroundWindow())
            {
                SUPPRESS_KEY.store(key.key, Ordering::Relaxed);
                return 1;
            }
        }
        CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
    }
    fn monitor() {
        MONITOR.get_or_init(|| {
            std::thread::spawn(|| unsafe {
                let module = GetModuleHandleW(std::ptr::null());
                SetWindowsHookExW(14, mouse_hook, module, 0);
                SetWindowsHookExW(13, key_hook, module, 0);
                loop {
                    let mut message = Msg::default();
                    while PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, 1) != 0 {
                        TranslateMessage(&message);
                        DispatchMessageW(&message);
                    }
                    if let Ok(mut browsers) = BROWSERS.lock() {
                        // Keep the actual process object, so Windows reusing a
                        // terminated PID cannot hide an unrelated application.
                        browsers.retain(|_, b| b.process.alive());
                        let hidden: std::collections::HashSet<_> = browsers
                            .values()
                            .filter(|b| !b.shown)
                            .map(|b| b.pid)
                            .collect();
                        if !hidden.is_empty() {
                            for (hwnd, pid) in windows() {
                                if hidden.contains(&pid) && IsWindowVisible(hwnd as Hwnd) != 0 {
                                    ShowWindow(hwnd as Hwnd, 0);
                                }
                            }
                        }
                    }
                    std::thread::sleep(Duration::from_millis(30));
                }
            });
        });
    }
    pub(super) fn attach(
        profile: &Path,
        port: u16,
        client: &reqwest::blocking::Client,
    ) -> Result<(), String> {
        let version: Value = client
            .get(format!("http://127.0.0.1:{port}/json/version"))
            .send()
            .and_then(|r| r.json())
            .map_err(|e| e.to_string())?;
        let endpoint = version["webSocketDebuggerUrl"]
            .as_str()
            .ok_or("浏览器控制地址缺失。")?
            .to_owned();
        if BROWSERS
            .lock()
            .map_err(|e| e.to_string())?
            .get(profile)
            .is_some_and(|b| b.endpoint == endpoint)
        {
            return Ok(());
        }
        let mut cdp = Cdp::connect(&endpoint)?;
        let processes = cdp.call("SystemInfo.getProcessInfo", json!({}))?;
        let pid = processes["processInfo"]
            .as_array()
            .and_then(|p| p.iter().find(|p| p["type"] == "browser"))
            .and_then(|p| p["id"].as_u64())
            .ok_or("无法识别豆包浏览器进程。")? as u32;
        let process = unsafe { OpenProcess(0x100000, 0, pid) };
        if process.is_null() {
            return Err("无法管理豆包浏览器窗口。".to_owned());
        }
        BROWSERS.lock().map_err(|e| e.to_string())?.insert(
            profile.to_owned(),
            Browser {
                pid,
                endpoint,
                shown: false,
                process: Arc::new(Process(process as usize)),
            },
        );
        monitor();
        hide_pid(pid);
        Ok(())
    }
    pub(super) fn show(profile: &Path) -> Result<(), String> {
        let mut browsers = BROWSERS.lock().map_err(|e| e.to_string())?;
        let browser = browsers.get_mut(profile).ok_or("豆包浏览器尚未运行。")?;
        browser.shown = true;
        let pid = browser.pid;
        for (hwnd, owner) in windows() {
            if owner == pid {
                unsafe {
                    let hwnd = hwnd as Hwnd;
                    let mut rect = Rect::default();
                    GetWindowRect(hwnd, &mut rect);
                    if rect.right < 0 || rect.bottom < 0 {
                        SetWindowPos(
                            hwnd,
                            std::ptr::null_mut(),
                            100,
                            80,
                            1600,
                            1000,
                            0x0004 | 0x0010,
                        );
                    }
                    ShowWindow(hwnd, 9);
                    SetForegroundWindow(hwnd);
                }
            }
        }
        Ok(())
    }
    pub(super) fn visible(profile: &Path) -> bool {
        let pid = BROWSERS
            .lock()
            .ok()
            .and_then(|b| b.get(profile).map(|b| b.pid));
        pid.is_some_and(|pid| {
            windows().iter().any(|(hwnd, owner)| {
                *owner == pid && unsafe { IsWindowVisible(*hwnd as Hwnd) != 0 }
            })
        })
    }
    pub(super) fn shutdown() {
        let browsers = BROWSERS
            .lock()
            .map(|b| b.values().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for browser in browsers {
            if !browser.process.alive() {
                continue;
            }
            // The endpoint is pinned to this managed browser instance.
            if let Ok(mut cdp) = Cdp::connect(&browser.endpoint) {
                let _ = cdp.socket.send(Message::Text(
                    json!({"id":1,"method":"Browser.close","params":{}})
                        .to_string()
                        .into(),
                ));
            }
        }
    }
}

pub(crate) fn attach(
    profile: &Path,
    port: u16,
    client: &reqwest::blocking::Client,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        native::attach(profile, port, client)
    }
    #[cfg(not(windows))]
    {
        let _ = (profile, port, client);
        Ok(())
    }
}
pub(crate) fn show(profile: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        native::show(profile)
    }
    #[cfg(not(windows))]
    {
        let _ = profile;
        Ok(())
    }
}
pub(crate) fn visible(profile: &Path) -> bool {
    #[cfg(windows)]
    {
        native::visible(profile)
    }
    #[cfg(not(windows))]
    {
        let _ = profile;
        false
    }
}
pub(crate) fn shutdown() {
    #[cfg(windows)]
    native::shutdown();
}
