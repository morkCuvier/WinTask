//! 系统托盘：tooltip「任务管理」，菜单显示/隐藏挂件、打开完整窗口、退出；左键抬起打开完整窗口。

use tauri::App;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

use crate::{commands, logging};

pub fn setup(app: &App) -> tauri::Result<()> {
    let toggle = MenuItemBuilder::with_id("toggle_widget", "显示/隐藏挂件").build(app)?;
    let open_manager = MenuItemBuilder::with_id("open_manager", "打开完整窗口").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&toggle)
        .item(&open_manager)
        .separator()
        .item(&quit)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip("任务管理");
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle_widget" => match commands::toggle_widget(app.clone()) {
                Ok(visible) => logging::info(format!("托盘切换挂件可见性: visible={visible}")),
                Err(err) => logging::error(format!("托盘切换挂件失败: {err}")),
            },
            "open_manager" => {
                if let Err(err) = commands::show_manager(app.clone()) {
                    logging::error(format!("托盘打开管理窗口失败: {err}"));
                }
            }
            "quit" => commands::exit_app(app.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
                && let Err(err) = commands::show_manager(tray.app_handle().clone())
            {
                logging::error(format!("托盘左键打开管理窗口失败: {err}"));
            }
        })
        .build(app)?;

    logging::info("系统托盘已初始化");
    Ok(())
}
