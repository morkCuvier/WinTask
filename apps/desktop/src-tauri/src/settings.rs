//! 设置持久化（`settings.json`，camelCase）。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::logging;

/// 首选回环端口：开发时外部 API 与桌面端复用的约定端口；被占用时启动器自动改用空闲端口。
pub const DEFAULT_API_PORT: u16 = 5080;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub locked: bool,
    pub topmost: bool,
    pub auto_start: bool,
}

pub fn settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

impl Settings {
    /// 读取设置：不存在用默认值；JSON 损坏时备份为 `settings.json.bak` 并回默认值；
    /// 旧版本遗留的 `apiBaseUrl` 字段会被 serde 忽略。
    pub fn load(path: &Path) -> Self {
        let raw = match fs::read_to_string(path) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Self::default(),
            Err(err) => {
                logging::warn(format!("读取 settings.json 失败: {err}"));
                return Self::default();
            }
        };

        match serde_json::from_str::<Settings>(&raw) {
            Ok(settings) => settings,
            Err(err) => {
                let backup = PathBuf::from(format!("{}.bak", path.display()));
                if backup.exists() {
                    let _ = fs::remove_file(&backup);
                }
                if let Err(rename_err) = fs::rename(path, &backup) {
                    logging::warn(format!("备份损坏的 settings.json 失败: {rename_err}"));
                } else {
                    logging::warn(format!(
                        "settings.json 解析失败，已备份到 {} 并回落默认值: {err}",
                        backup.display()
                    ));
                }
                Self::default()
            }
        }
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        let json = serde_json::to_string_pretty(self).map_err(|err| err.to_string())?;
        fs::write(path, json).map_err(|err| err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_settings_path(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "wintask-settings-test-{}-{name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir.join("settings.json")
    }

    #[test]
    fn defaults_and_camel_case_serialization() {
        let settings = Settings::default();
        assert!(!settings.locked);
        assert!(!settings.topmost);
        assert!(!settings.auto_start);

        let json = serde_json::to_string(&settings).expect("serialize settings");
        assert!(json.contains("\"autoStart\":false"));
        assert!(!json.contains("apiBaseUrl"));
        assert!(!json.contains("auto_start"));

        let parsed: Settings = serde_json::from_str(r#"{"locked":true,"topmost":true}"#)
            .expect("deserialize defaults");
        assert!(parsed.locked);
        assert!(parsed.topmost);
        assert!(!parsed.auto_start);
    }

    #[test]
    fn corrupt_json_is_backed_up_and_falls_back_to_default() {
        let path = temp_settings_path("corrupt");
        fs::write(&path, "{ not valid json").expect("write corrupt settings");

        let loaded = Settings::load(&path);

        assert_eq!(loaded, Settings::default());
        let backup = PathBuf::from(format!("{}.bak", path.display()));
        assert!(backup.exists(), "backup file should exist");
        assert_eq!(
            fs::read_to_string(&backup).expect("read backup"),
            "{ not valid json"
        );
        assert!(!path.exists(), "corrupt file should be moved to backup");
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }

    #[test]
    fn ignores_legacy_api_base_url_and_roundtrips() {
        let path = temp_settings_path("roundtrip");
        fs::write(
            &path,
            r#"{"locked":true,"topmost":false,"autoStart":true,"apiBaseUrl":"http://127.0.0.1:5080"}"#,
        )
        .expect("write settings");

        let loaded = Settings::load(&path);
        assert!(loaded.locked);
        assert!(loaded.auto_start);

        let mut saved = loaded.clone();
        saved.locked = false;
        saved.topmost = true;
        saved.save(&path).expect("save settings");
        let saved_text = fs::read_to_string(&path).expect("read saved settings");
        assert!(!saved_text.contains("apiBaseUrl"));
        let loaded_again = Settings::load(&path);
        assert!(loaded_again.topmost);
        assert!(!loaded_again.locked);
        assert_eq!(
            settings_file_path(path.parent().expect("parent")),
            path,
            "settings path helper should join settings.json"
        );
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }
}
