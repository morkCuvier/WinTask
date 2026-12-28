//! 桌面挂靠（按 D-01 PoC 结论实现）：
//! 旧系统挂到含 `SHELLDLL_DefView` 的顶层桌面图标宿主（WorkerW/Progman）；Windows 11 24H2+ 的
//! Progman 直接包含 `SHELLDLL_DefView` 与背景 WorkerW，此结构下需挂到 `SHELLDLL_DefView` 才能
//! 接收真实鼠标/拖拽输入。统一使用 owner 模式（保持 `WS_POPUP`，`SetParent` + `WS_EX_TOOLWINDOW`），
//! 不挂兄弟壁纸 WorkerW。隐藏顶层辅助窗口接收 `TaskbarCreated` / `WM_DISPLAYCHANGE` 广播；
//! Explorer 重启销毁挂件后使用递增 label（widget2、widget3…）重建并重新挂靠。

use std::collections::HashMap;
use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_window_state::AppHandleExt;

use crate::logging;

type Hwnd = isize;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[allow(non_snake_case)]
struct WndClassExW {
    cbSize: u32,
    style: u32,
    lpfnWndProc: unsafe extern "system" fn(Hwnd, u32, usize, isize) -> isize,
    cbClsExtra: i32,
    cbWndExtra: i32,
    hInstance: isize,
    hIcon: isize,
    hCursor: isize,
    hbrBackground: isize,
    lpszMenuName: *const u16,
    lpszClassName: *const u16,
    hIconSm: isize,
}

#[link(name = "user32")]
unsafe extern "system" {
    fn FindWindowW(class: *const u16, window: *const u16) -> Hwnd;
    fn FindWindowExW(
        parent: Hwnd,
        child_after: Hwnd,
        class: *const u16,
        window: *const u16,
    ) -> Hwnd;
    fn EnumWindows(callback: unsafe extern "system" fn(Hwnd, isize) -> i32, lparam: isize) -> i32;
    fn SendMessageTimeoutW(
        hwnd: Hwnd,
        msg: u32,
        wparam: usize,
        lparam: isize,
        flags: u32,
        timeout: u32,
        result: *mut usize,
    ) -> isize;
    fn SetParent(child: Hwnd, parent: Hwnd) -> Hwnd;
    fn GetAncestor(hwnd: Hwnd, flags: u32) -> Hwnd;
    fn IsWindow(hwnd: Hwnd) -> i32;
    fn GetWindowRect(hwnd: Hwnd, rect: *mut Rect) -> i32;
    fn SetWindowPos(
        hwnd: Hwnd,
        insert_after: Hwnd,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        flags: u32,
    ) -> i32;
    fn GetWindowLongPtrW(hwnd: Hwnd, index: i32) -> isize;
    fn SetWindowLongPtrW(hwnd: Hwnd, index: i32, value: isize) -> isize;
    fn RegisterWindowMessageW(name: *const u16) -> u32;
    fn RegisterClassExW(class: *const WndClassExW) -> u16;
    fn CreateWindowExW(
        ex_style: u32,
        class: *const u16,
        name: *const u16,
        style: u32,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        parent: Hwnd,
        menu: Hwnd,
        inst: isize,
        param: *mut c_void,
    ) -> Hwnd;
    fn DefWindowProcW(hwnd: Hwnd, msg: u32, wparam: usize, lparam: isize) -> isize;
    fn GetSystemMetrics(index: i32) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleW(name: *const u16) -> isize;
    fn GetLastError() -> u32;
    fn SetLastError(code: u32);
}

#[repr(C)]
struct OsVersionInfoW {
    size: u32,
    major: u32,
    minor: u32,
    build: u32,
    platform_id: u32,
    csd: [u16; 128],
}

#[link(name = "ntdll")]
unsafe extern "system" {
    fn RtlGetVersion(info: *mut OsVersionInfoW) -> i32;
}

const GWL_STYLE: i32 = -16;
const GWL_EXSTYLE: i32 = -20;
const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
const WS_EX_APPWINDOW: isize = 0x0004_0000;
const GA_PARENT: u32 = 1;
const WS_POPUP: isize = 0x8000_0000u32 as i32 as isize;
const WS_CHILD: isize = 0x4000_0000u32 as i32 as isize;
const SWP_NOZORDER: u32 = 0x0004;
const SWP_NOACTIVATE: u32 = 0x0010;
const SWP_FRAMECHANGED: u32 = 0x0020;
const SWP_SHOWWINDOW: u32 = 0x0040;
const SMTO_NORMAL: u32 = 0x0000;
const SMTO_ABORTIFHUNG: u32 = 0x0002;
const WM_DISPLAYCHANGE: u32 = 0x007E;
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;
const PROGMAN_SPAWN_WORKERW_MSG: u32 = 0x052C;
const WIN11_24H2_BUILD: u32 = 26100;

static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);
static REATTACH_REQUESTED: AtomicBool = AtomicBool::new(false);
static RECREATED_COUNT: AtomicU32 = AtomicU32::new(0);

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn hex(hwnd: Hwnd) -> String {
    if hwnd == 0 {
        "0".to_string()
    } else {
        format!("0x{:X}", hwnd as usize)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DesktopMode {
    Attached,
    Floating,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopState {
    pub desired_topmost: bool,
    pub effective: DesktopMode,
    pub fallback_reason: Option<String>,
}

struct DesktopInner {
    desired_topmost: bool,
    effective: DesktopMode,
    fallback_reason: Option<String>,
    workerw: Hwnd,
    widget_label: String,
    helper_hwnd: Hwnd,
}

pub struct DesktopHostState {
    inner: Mutex<DesktopInner>,
}

impl DesktopHostState {
    fn new(desired_topmost: bool, helper_hwnd: Hwnd) -> Self {
        Self {
            inner: Mutex::new(DesktopInner {
                desired_topmost,
                effective: DesktopMode::Floating,
                fallback_reason: None,
                workerw: 0,
                widget_label: "widget".to_string(),
                helper_hwnd,
            }),
        }
    }

    fn lock(&self) -> MutexGuard<'_, DesktopInner> {
        self.inner.lock().expect("desktop host lock poisoned")
    }
}

fn snapshot(inner: &DesktopInner) -> DesktopState {
    DesktopState {
        desired_topmost: inner.desired_topmost,
        effective: inner.effective,
        fallback_reason: inner.fallback_reason.clone(),
    }
}

#[derive(Default)]
struct EnumHosts {
    defview_host: Hwnd,
    defview: Hwnd,
}

unsafe extern "system" fn enum_find_defview_host(hwnd: Hwnd, lparam: isize) -> i32 {
    // SAFETY: lparam 来自本函数调用方传入的 &mut EnumHosts；class 字符串在调用期间有效。
    unsafe {
        let shell_view = wide("SHELLDLL_DefView");
        let child = FindWindowExW(hwnd, 0, shell_view.as_ptr(), std::ptr::null());
        if child != 0 {
            let hosts = &mut *(lparam as *mut EnumHosts);
            if hosts.defview_host == 0 {
                hosts.defview_host = hwnd;
                hosts.defview = child;
            }
        }
    }
    1
}

unsafe extern "system" fn helper_wndproc(
    hwnd: Hwnd,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    let taskbar_id = TASKBAR_CREATED_MSG.load(Ordering::SeqCst);
    if taskbar_id != 0 && msg == taskbar_id {
        logging::info("桌面辅助窗口收到 TaskbarCreated 广播");
        REATTACH_REQUESTED.store(true, Ordering::SeqCst);
    } else if msg == WM_DISPLAYCHANGE {
        logging::info("桌面辅助窗口收到 WM_DISPLAYCHANGE 广播");
        REATTACH_REQUESTED.store(true, Ordering::SeqCst);
    }
    // SAFETY: 转发给默认窗口过程，参数来自系统回调原样传递。
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn setup_desktop_monitor() -> Hwnd {
    // SAFETY: 创建隐藏顶层辅助窗口（非 HWND_MESSAGE，才能接收广播）；类名/窗口名与模块句柄在调用期间有效。
    unsafe {
        let taskbar_id = RegisterWindowMessageW(wide("TaskbarCreated").as_ptr());
        TASKBAR_CREATED_MSG.store(taskbar_id, Ordering::SeqCst);

        let hinstance = GetModuleHandleW(std::ptr::null());
        let class_name = wide("WinTaskDesktopMonitor");
        let window_name = wide("WinTaskDesktopMonitorWindow");
        let wc = WndClassExW {
            cbSize: std::mem::size_of::<WndClassExW>() as u32,
            style: 0,
            lpfnWndProc: helper_wndproc,
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinstance,
            hIcon: 0,
            hCursor: 0,
            hbrBackground: 0,
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
            hIconSm: 0,
        };
        let atom = RegisterClassExW(&wc);
        if atom == 0 {
            logging::warn(format!("RegisterClassExW 失败: err={}", GetLastError()));
        }
        let helper = CreateWindowExW(
            0,
            class_name.as_ptr(),
            window_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            hinstance,
            std::ptr::null_mut(),
        );
        if helper == 0 {
            logging::warn(format!("创建桌面辅助窗口失败: err={}", GetLastError()));
        } else {
            logging::info(format!("桌面辅助窗口已创建: {}", hex(helper)));
        }
        helper
    }
}

/// 查询当前 Windows 构建号；失败时返回 0（沿用旧宿主逻辑）。
fn windows_build_number() -> u32 {
    let mut info = OsVersionInfoW {
        size: std::mem::size_of::<OsVersionInfoW>() as u32,
        major: 0,
        minor: 0,
        build: 0,
        platform_id: 0,
        csd: [0; 128],
    };
    // SAFETY: info 是有效可写的 OSVERSIONINFOW 结构，size 已按结构大小设置。
    let status = unsafe { RtlGetVersion(&mut info) };
    if status == 0 { info.build } else { 0 }
}

/// 选择挂件挂靠目标：Win11 24H2+ 的 Progman 宿主下改挂其子窗口 SHELLDLL_DefView，其余保持原宿主。
fn select_attach_target(host: Hwnd, defview: Hwnd, progman: Hwnd, build: u32) -> Hwnd {
    if host != 0 && host == progman && build >= WIN11_24H2_BUILD && defview != 0 {
        defview
    } else {
        host
    }
}

fn find_defview_host() -> Hwnd {
    // SAFETY: Win32 窗口查找/枚举调用；EnumHosts 在调用期间有效且只在本线程访问。
    unsafe {
        let progman = FindWindowW(wide("Progman").as_ptr(), std::ptr::null());
        if progman != 0 {
            let mut result: usize = 0;
            let _ = SendMessageTimeoutW(
                progman,
                PROGMAN_SPAWN_WORKERW_MSG,
                0,
                0,
                SMTO_NORMAL | SMTO_ABORTIFHUNG,
                1000,
                &mut result,
            );
        }
        let mut hosts = EnumHosts::default();
        let _ = EnumWindows(
            enum_find_defview_host,
            &mut hosts as *mut EnumHosts as isize,
        );
        let target = select_attach_target(
            hosts.defview_host,
            hosts.defview,
            progman,
            windows_build_number(),
        );
        if target != 0 {
            target
        } else {
            // 某些系统/Explorer 状态下顶层 WorkerW 直接包含 SHELLDLL_DefView，回退查找顶层 WorkerW。
            FindWindowW(wide("WorkerW").as_ptr(), std::ptr::null())
        }
    }
}

fn widget_hwnd(widget: &WebviewWindow) -> Result<Hwnd, String> {
    widget
        .hwnd()
        .map(|handle| handle.0 as isize)
        .map_err(|err| format!("无法获取挂件 HWND: {err}"))
}

fn is_hwnd_valid(hwnd: Hwnd) -> bool {
    hwnd != 0 && unsafe { IsWindow(hwnd) != 0 }
}

fn read_rect(hwnd: Hwnd) -> Rect {
    let mut rect = Rect::default();
    // SAFETY: rect 为本栈上有效可写指针。
    unsafe {
        let _ = GetWindowRect(hwnd, &mut rect);
    }
    rect
}

fn is_widget_valid(widget: &WebviewWindow) -> bool {
    widget_hwnd(widget).map(is_hwnd_valid).unwrap_or(false)
}

fn try_attach(widget: &WebviewWindow) -> Result<Hwnd, String> {
    let hwnd = widget_hwnd(widget)?;
    if !is_hwnd_valid(hwnd) {
        return Err(format!("挂件窗口句柄 {} 无效", hex(hwnd)));
    }
    let host = find_defview_host();
    if host == 0 {
        return Err("未找到桌面图标宿主（SHELLDLL_DefView）".to_string());
    }

    // SAFETY: hwnd/host 已校验有效；样式与坐标修改均在主线程执行（owner 模式）。
    unsafe {
        let before = read_rect(hwnd);
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        SetLastError(0);
        let old_parent = SetParent(hwnd, host);
        let err = GetLastError();
        let ancestor = GetAncestor(hwnd, GA_PARENT);
        if err != 0 || ancestor != host {
            return Err(format!(
                "SetParent 失败（old_parent={}, ancestor={}, err={err}）",
                hex(old_parent),
                hex(ancestor)
            ));
        }

        // owner 模式：保持 WS_POPUP，只调整扩展样式，点击后前台窗口为挂件自身。
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let new_ex_style = (ex_style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_ex_style);

        let width = (before.right - before.left).max(1);
        let height = (before.bottom - before.top).max(1);
        let placed = SetWindowPos(
            hwnd,
            0,
            before.left,
            before.top,
            width,
            height,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
        );
        if placed == 0 {
            return Err(format!("SetWindowPos 失败: err={}", GetLastError()));
        }
        let ancestor_after = GetAncestor(hwnd, GA_PARENT);
        if ancestor_after != host {
            return Err(format!(
                "挂靠后父窗口关系丢失: ancestor={}",
                hex(ancestor_after)
            ));
        }
        logging::info(format!(
            "挂件已挂靠到桌面图标宿主 {}（hwnd={}, style={:#x}）",
            hex(host),
            hex(hwnd),
            style
        ));
    }
    Ok(host)
}

fn detach(widget: &WebviewWindow) {
    let Ok(hwnd) = widget_hwnd(widget) else {
        return;
    };
    if !is_hwnd_valid(hwnd) {
        return;
    }
    // SAFETY: hwnd 有效；恢复标准顶层窗口样式并脱离 owner/parent 关系。
    unsafe {
        let before = read_rect(hwnd);
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let _ = SetParent(hwnd, 0);
        let restored_style = (style & !WS_CHILD) | WS_POPUP;
        SetWindowLongPtrW(hwnd, GWL_STYLE, restored_style);
        let _ = SetWindowPos(
            hwnd,
            0,
            before.left,
            before.top,
            (before.right - before.left).max(1),
            (before.bottom - before.top).max(1),
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        logging::info(format!("挂件已脱离桌面层（hwnd={}）", hex(hwnd)));
    }
}

/// 与 tauri-plugin-window-state 2.5.1 的 WindowState 同形；字段用于严格反序列化校验，
/// 保证状态文件能被插件整文件加载（插件加载失败时会忽略全部状态，包括 widget）。
#[allow(dead_code)]
#[derive(serde::Deserialize)]
struct SavedWindowState {
    width: u32,
    height: u32,
    x: i32,
    y: i32,
    prev_x: i32,
    prev_y: i32,
    maximized: bool,
    visible: bool,
    decorated: bool,
    fullscreen: bool,
}

/// 按插件相同的整文件 schema 解析状态内容，判断插件是否会恢复挂件位置。
fn has_saved_widget_state(content: &str) -> bool {
    serde_json::from_str::<HashMap<String, SavedWindowState>>(content)
        .map(|states| states.contains_key("widget"))
        .unwrap_or(false)
}

/// 读取窗口状态文件；文件不存在、损坏或不含挂件记录时视为没有保存位置。
fn has_saved_widget_position(state_path: &Path) -> bool {
    std::fs::read_to_string(state_path)
        .map(|content| has_saved_widget_state(&content))
        .unwrap_or(false)
}

fn place_default(widget: &WebviewWindow) -> Result<(), String> {
    let monitor = widget
        .primary_monitor()
        .map_err(|err| format!("primary_monitor 失败: {err}"))?
        .ok_or_else(|| "未找到主显示器".to_string())?;
    let scale = monitor.scale_factor();
    let size = monitor.size();
    let pos = monitor.position();
    let width = (340.0 * scale) as i32;
    let margin = (40.0 * scale) as i32;
    let x = pos.x + size.width as i32 - width - margin;
    let y = pos.y + margin;
    widget
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|err| format!("set_position 失败: {err}"))?;
    logging::info(format!("挂件已放置到默认位置 ({x}, {y})"));
    Ok(())
}

fn ensure_visible(widget: &WebviewWindow) {
    let Ok(hwnd) = widget_hwnd(widget) else {
        return;
    };
    if !is_hwnd_valid(hwnd) {
        return;
    }
    let rect = read_rect(hwnd);
    // SAFETY: 读取虚拟屏幕边界用于位置校验。
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let intersects =
        rect.right > vx && rect.left < vx + vw && rect.bottom > vy && rect.top < vy + vh;
    if !intersects {
        logging::warn("挂件位置超出可见屏幕范围，归位主屏右上角");
        let _ = place_default(widget);
    }
}

fn apply_attach(widget: &WebviewWindow, inner: &mut DesktopInner) -> Result<(), String> {
    if inner.desired_topmost {
        detach(widget);
        widget
            .set_always_on_top(true)
            .map_err(|err| format!("set_always_on_top(true) 失败: {err}"))?;
        inner.effective = DesktopMode::Floating;
        inner.fallback_reason = None;
        inner.workerw = 0;
        return Ok(());
    }

    let _ = widget.set_always_on_top(false);
    match try_attach(widget) {
        Ok(host) => {
            inner.effective = DesktopMode::Attached;
            inner.fallback_reason = None;
            inner.workerw = host;
            ensure_visible(widget);
            Ok(())
        }
        Err(err) => {
            logging::warn(format!("桌面挂靠失败，自动降级为置顶悬浮: {err}"));
            let _ = widget.set_always_on_top(true);
            inner.effective = DesktopMode::Floating;
            inner.fallback_reason = Some(err.clone());
            inner.workerw = 0;
            Err(err)
        }
    }
}

fn current_widget(app: &AppHandle) -> Option<WebviewWindow> {
    let state = app.try_state::<DesktopHostState>()?;
    let label = state.lock().widget_label.clone();
    let widget = app.get_webview_window(&label)?;
    if is_widget_valid(&widget) {
        Some(widget)
    } else {
        None
    }
}

fn recreate_widget(app: &AppHandle) -> Result<WebviewWindow, String> {
    let next = RECREATED_COUNT.fetch_add(1, Ordering::SeqCst) + 2;
    let label = format!("widget{next}");
    logging::info(format!(
        "旧挂件窗口已失效，使用新 label {label} 重建挂件窗口"
    ));
    let widget = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("我的任务")
        .inner_size(340.0, 480.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(true)
        .build()
        .map_err(|err| format!("重建挂件窗口失败: {err}"))?;
    {
        let state = app.state::<DesktopHostState>();
        let mut inner = state.lock();
        inner.widget_label = label;
    }
    Ok(widget)
}

fn ensure_widget(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(widget) = current_widget(app) {
        return Ok(widget);
    }
    let widget = recreate_widget(app)?;
    if let Err(err) = place_default(&widget) {
        logging::warn(format!("重建后的挂件默认定位失败: {err}"));
    }
    Ok(widget)
}

fn handle_broadcast(app: &AppHandle) {
    let had_widget = current_widget(app).is_some();
    match ensure_widget(app) {
        Ok(widget) => {
            if had_widget && !widget.is_visible().unwrap_or(false) {
                logging::info("挂件处于隐藏状态，跳过广播触发的重挂");
                return;
            }
            if had_widget {
                ensure_visible(&widget);
            }
            let state = app.state::<DesktopHostState>();
            let mut inner = state.lock();
            let _ = apply_attach(&widget, &mut inner);
            logging::info(format!(
                "广播触发的桌面状态校验完成: desired_topmost={} effective={:?} fallback={:?}",
                inner.desired_topmost, inner.effective, inner.fallback_reason
            ));
        }
        Err(err) => logging::error(format!("广播触发的挂件重建失败: {err}")),
    }
}

fn spawn_broadcast_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(200));
            if REATTACH_REQUESTED.swap(false, Ordering::SeqCst) {
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || handle_broadcast(&handle));
            }
        }
    });
}

/// 初始化桌面挂靠状态、隐藏广播窗口、执行初始模式并启动广播监听。
pub fn setup(app: &AppHandle, topmost: bool) {
    let helper_hwnd = setup_desktop_monitor();
    app.manage(DesktopHostState::new(topmost, helper_hwnd));

    if let Some(widget) = current_widget(app) {
        // window-state 插件只会在状态文件可被完整加载时恢复位置；首次启动或状态不可用时使用主屏右上角默认定位。
        let has_saved_position = app
            .path()
            .app_config_dir()
            .ok()
            .map(|dir| dir.join(app.filename()))
            .map(|path| has_saved_widget_position(&path))
            .unwrap_or(false);
        if has_saved_position {
            ensure_visible(&widget);
        } else if let Err(err) = place_default(&widget) {
            logging::warn(format!("初始默认定位失败: {err}"));
        }

        let state = app.state::<DesktopHostState>();
        let mut inner = state.lock();
        let _ = apply_attach(&widget, &mut inner);
        logging::info(format!(
            "初始桌面模式: desired_topmost={} effective={:?} fallback={:?} helper_hwnd={}",
            inner.desired_topmost,
            inner.effective,
            inner.fallback_reason,
            hex(inner.helper_hwnd)
        ));
    } else {
        logging::warn("初始化时未找到挂件窗口");
    }

    spawn_broadcast_watcher(app.clone());
}

pub fn state_snapshot(app: &AppHandle) -> DesktopState {
    match app.try_state::<DesktopHostState>() {
        Some(state) => snapshot(&state.lock()),
        None => DesktopState {
            desired_topmost: false,
            effective: DesktopMode::Floating,
            fallback_reason: Some("桌面状态尚未初始化".to_string()),
        },
    }
}

pub fn widget_label(app: &AppHandle) -> String {
    app.try_state::<DesktopHostState>()
        .map(|state| state.lock().widget_label.clone())
        .unwrap_or_else(|| "widget".to_string())
}

pub fn set_desired_topmost(app: &AppHandle, topmost: bool) -> DesktopState {
    let state = app.state::<DesktopHostState>();
    {
        let mut inner = state.lock();
        inner.desired_topmost = topmost;
    }

    match ensure_widget(app) {
        Ok(widget) => {
            let mut inner = state.lock();
            let _ = apply_attach(&widget, &mut inner);
            snapshot(&inner)
        }
        Err(err) => {
            let mut inner = state.lock();
            inner.effective = DesktopMode::Floating;
            inner.fallback_reason = Some(err);
            snapshot(&inner)
        }
    }
}

/// 显示挂件（托盘/单实例/隐藏后恢复）：必要时重建、重新挂靠并发出 `widget-shown`。
pub fn show_widget(app: &AppHandle) {
    match ensure_widget(app) {
        Ok(widget) => {
            if let Err(err) = widget.show() {
                logging::error(format!("显示挂件失败: {err}"));
                return;
            }
            {
                let state = app.state::<DesktopHostState>();
                let mut inner = state.lock();
                let _ = apply_attach(&widget, &mut inner);
            }
            ensure_visible(&widget);
            if let Err(err) = widget.emit("widget-shown", ()) {
                logging::warn(format!("发送 widget-shown 失败: {err}"));
            }
            logging::info("挂件已显示");
        }
        Err(err) => logging::error(format!("显示挂件失败: {err}")),
    }
}

pub fn toggle_widget(app: &AppHandle) -> Result<bool, String> {
    let widget = ensure_widget(app)?;
    if widget.is_visible().unwrap_or(false) {
        widget
            .hide()
            .map_err(|err| format!("隐藏挂件失败: {err}"))?;
        logging::info("挂件已隐藏");
        return Ok(false);
    }

    widget
        .show()
        .map_err(|err| format!("显示挂件失败: {err}"))?;
    {
        let state = app.state::<DesktopHostState>();
        let mut inner = state.lock();
        let _ = apply_attach(&widget, &mut inner);
    }
    ensure_visible(&widget);
    widget
        .emit("widget-shown", ())
        .map_err(|err| format!("发送 widget-shown 失败: {err}"))?;
    logging::info("挂件已显示");
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FULL_WIDGET_STATE: &str = r#"{
  "widget": {
    "width": 425,
    "height": 600,
    "x": 1445,
    "y": 50,
    "prev_x": 0,
    "prev_y": 0,
    "maximized": false,
    "visible": true,
    "decorated": true,
    "fullscreen": false
  }
}"#;

    #[test]
    fn detects_saved_widget_state() {
        assert!(has_saved_widget_state(FULL_WIDGET_STATE));
        assert!(has_saved_widget_state(
            r#"{"widget":{"width":425,"height":600,"x":1445,"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false},"manager":{"width":1114,"height":758,"x":50,"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":false,"decorated":true,"fullscreen":false}}"#
        ));
        assert!(!has_saved_widget_state(r#"{"manager":{"x":1,"y":2}}"#));
        assert!(!has_saved_widget_state(r#"{"widget":{}}"#));
        assert!(!has_saved_widget_state(r#"{"widget":{"x":160,"y":160}}"#));
        assert!(!has_saved_widget_state(
            r#"{"widget":{"width":"bad","height":600,"x":1445,"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false}}"#
        ));
        // 插件按整文件反序列化：任一其它条目损坏都会导致全部状态（含 widget）不被恢复。
        assert!(!has_saved_widget_state(
            r#"{"widget":{"width":425,"height":600,"x":1445,"y":50,"prev_x":0,"prev_y":0,"maximized":false,"visible":true,"decorated":true,"fullscreen":false},"widget2":{"x":1}}"#
        ));
        assert!(!has_saved_widget_state("not json"));
        assert!(!has_saved_widget_state(""));
    }

    #[test]
    fn detects_widget_position_from_state_file() {
        let dir =
            std::env::temp_dir().join(format!("wintask-desktop-host-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let path = dir.join(".window-state.json");
        std::fs::write(&path, FULL_WIDGET_STATE).expect("write state");
        assert!(has_saved_widget_position(&path));
        std::fs::write(&path, "not json").expect("write invalid state");
        assert!(!has_saved_widget_position(&path));
        std::fs::remove_dir_all(&dir).expect("remove temp dir");
        assert!(!has_saved_widget_position(&path));
    }

    #[test]
    fn selects_defview_host_on_windows_11_24h2_and_later() {
        // Win11 24H2+ 的 Progman 宿主下真实鼠标输入不会送达挂件，需挂到其子窗口 SHELLDLL_DefView。
        assert_eq!(
            select_attach_target(0x1017A, 0x10186, 0x1017A, 26100),
            0x10186
        );
        assert_eq!(
            select_attach_target(0x1017A, 0x10186, 0x1017A, 26300),
            0x10186
        );
        // Win10 22H2 及更早保持原有宿主，兼容旧行为。
        assert_eq!(
            select_attach_target(0x1017A, 0x10186, 0x1017A, 19045),
            0x1017A
        );
        // 经典顶层 WorkerW 宿主（host != Progman）保持原逻辑。
        assert_eq!(select_attach_target(0x200, 0x10186, 0x1017A, 26300), 0x200);
        // DefView 缺失时回退宿主。
        assert_eq!(select_attach_target(0x1017A, 0, 0x1017A, 26300), 0x1017A);
        // 未找到宿主时返回 0。
        assert_eq!(select_attach_target(0, 0x10186, 0x1017A, 26300), 0);
    }
}
