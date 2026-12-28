//! 暴露给前端的 Tauri 命令：薄封装设置、桌面状态、窗口、API 启动器与退出逻辑。

use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_autostart::ManagerExt;

use crate::api_launcher::{self, ApiStatus};
use crate::desktop_host::{self, DesktopState};
use crate::logging;
use crate::settings::{Settings, settings_file_path};

/// 退出应用标志：仅在 `exit_app` 置位后允许挂件窗口关闭。
pub static EXITING: AtomicBool = AtomicBool::new(false);

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| settings_file_path(&dir))
        .map_err(|err| format!("无法获取应用配置目录: {err}"))
}

#[tauri::command]
pub fn get_settings(app: AppHandle, state: State<'_, Mutex<Settings>>) -> Result<Settings, String> {
    let _ = app;
    let settings = state.lock().expect("settings lock poisoned");
    Ok(settings.clone())
}

#[tauri::command]
pub fn set_locked(
    locked: bool,
    app: AppHandle,
    state: State<'_, Mutex<Settings>>,
) -> Result<Settings, String> {
    let path = settings_path(&app)?;
    let mut settings = state.lock().expect("settings lock poisoned");
    settings.locked = locked;
    settings.save(&path)?;
    logging::info(format!("锁定位置已更新: locked={locked}"));
    Ok(settings.clone())
}

#[tauri::command]
pub fn set_topmost(
    topmost: bool,
    app: AppHandle,
    state: State<'_, Mutex<Settings>>,
) -> Result<DesktopState, String> {
    let path = settings_path(&app)?;
    {
        let mut settings = state.lock().expect("settings lock poisoned");
        settings.topmost = topmost;
        settings.save(&path)?;
    }
    let snapshot = desktop_host::set_desired_topmost(&app, topmost);
    logging::info(format!(
        "置顶设置为 {topmost}，实际模式={:?}，降级原因={:?}",
        snapshot.effective, snapshot.fallback_reason
    ));
    Ok(snapshot)
}

#[tauri::command]
pub fn set_autostart(
    enabled: bool,
    app: AppHandle,
    state: State<'_, Mutex<Settings>>,
) -> Result<Settings, String> {
    let path = settings_path(&app)?;
    let autolaunch = app.autolaunch();
    if enabled {
        autolaunch.enable().map_err(|err| err.to_string())?;
    } else {
        autolaunch.disable().map_err(|err| err.to_string())?;
    }
    let actual = autolaunch.is_enabled().map_err(|err| err.to_string())?;
    let mut settings = state.lock().expect("settings lock poisoned");
    settings.auto_start = actual;
    settings.save(&path)?;
    logging::info(format!("开机启动已同步: autoStart={actual}"));
    Ok(settings.clone())
}

#[tauri::command]
pub fn get_desktop_state(app: AppHandle) -> DesktopState {
    desktop_host::state_snapshot(&app)
}

#[tauri::command]
pub fn get_widget_label(app: AppHandle) -> String {
    desktop_host::widget_label(&app)
}

#[tauri::command]
pub fn show_manager(app: AppHandle) -> Result<(), String> {
    let manager = app
        .get_webview_window("manager")
        .ok_or_else(|| "未找到管理窗口".to_string())?;
    manager.show().map_err(|err| err.to_string())?;
    let _ = manager.unminimize();
    manager.set_focus().map_err(|err| err.to_string())?;
    manager
        .emit("manager-shown", ())
        .map_err(|err| err.to_string())?;
    logging::info("管理窗口已显示");
    Ok(())
}

#[tauri::command]
pub fn toggle_widget(app: AppHandle) -> Result<bool, String> {
    desktop_host::toggle_widget(&app)
}

#[tauri::command]
pub async fn ensure_api(app: AppHandle) -> ApiStatus {
    api_launcher::ensure_api(app).await
}

#[tauri::command]
pub async fn get_api_base_url(app: AppHandle) -> Result<String, String> {
    api_launcher::api_base_url(&app).await
}

#[tauri::command]
pub fn exit_app(app: AppHandle) {
    EXITING.store(true, Ordering::SeqCst);
    logging::info("收到退出请求，开始回收自有 API 子进程");
    api_launcher::shutdown(&app);
    app.exit(0);
}
