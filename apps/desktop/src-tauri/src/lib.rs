mod api_launcher;
mod commands;
mod desktop_host;
mod logging;
mod settings;
mod tray;

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_window_state::StateFlags;

use crate::settings::{Settings, settings_file_path};

fn initialize(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle: AppHandle = app.handle().clone();

    if let Ok(log_dir) = app.path().app_log_dir() {
        logging::init(log_dir);
    }
    logging::info("WinTask 启动");

    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("无法获取应用配置目录: {err}"))?;
    if let Err(err) = std::fs::create_dir_all(&config_dir) {
        logging::warn(format!("创建应用配置目录失败: {err}"));
    }
    let settings_path = settings_file_path(&config_dir);
    let mut settings = Settings::load(&settings_path);

    // 开机自启以系统实际状态为准，同步写回 settings.json。
    match handle.autolaunch().is_enabled() {
        Ok(actual) => {
            if actual != settings.auto_start {
                settings.auto_start = actual;
                logging::info(format!("启动时同步开机自启状态为 {actual}"));
            }
        }
        Err(err) => logging::warn(format!("读取开机自启状态失败: {err}")),
    }
    if let Err(err) = settings.save(&settings_path) {
        logging::warn(format!("保存 settings.json 失败: {err}"));
    }

    // 状态在 Builder 阶段已注册（早于窗口页面加载），这里只更新为磁盘上的真实设置。
    {
        let state = app.state::<Mutex<Settings>>();
        *state.lock().expect("settings lock poisoned") = settings.clone();
    }

    if let Err(err) = tray::setup(app) {
        logging::error(format!("系统托盘初始化失败: {err}"));
    }

    desktop_host::setup(&handle, settings.topmost);

    // 后端预热：不阻塞窗口显示；前端 ensure_api 会等待同一 single-flight 门。
    let prewarm = handle.clone();
    tauri::async_runtime::spawn(async move {
        let status = api_launcher::ensure_api(prewarm).await;
        logging::info(format!(
            "API 预热完成: running={} owned={} message={:?}",
            status.running, status.owned, status.message
        ));
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 必须在窗口页面加载前注册，避免前端启动即调用 get_api_base_url/get_settings 时状态尚未就绪。
        .manage(Mutex::new(Settings::default()))
        .manage(api_launcher::ApiLauncherState::default())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            logging::info("检测到第二实例，显示挂件并打开管理窗口");
            desktop_host::show_widget(app);
            if let Err(err) = commands::show_manager(app.clone()) {
                logging::error(format!("单实例回调打开管理窗口失败: {err}"));
            }
        }))
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&["manager"])
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::set_locked,
            commands::set_topmost,
            commands::set_autostart,
            commands::get_desktop_state,
            commands::get_widget_label,
            commands::show_manager,
            commands::toggle_widget,
            commands::ensure_api,
            commands::get_api_base_url,
            commands::exit_app
        ])
        .setup(|app| initialize(app))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == "manager" {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.emit("manager-hidden", ());
                    logging::info("管理窗口关闭被拦截为隐藏");
                } else if label.starts_with("widget")
                    && !commands::EXITING.load(std::sync::atomic::Ordering::SeqCst)
                {
                    api.prevent_close();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building WinTask")
        .run(|app, event| match event {
            RunEvent::ExitRequested { .. } => {
                api_launcher::shutdown(app);
            }
            RunEvent::Exit => {
                api_launcher::shutdown(app);
                logging::info("WinTask 已退出");
            }
            _ => {}
        });
}
