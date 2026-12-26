//! 设置持久化（`settings.json`，camelCase）与 API 回环地址校验。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::logging;

pub const DEFAULT_API_BASE_URL: &str = "http://127.0.0.1:5080";
pub const DEFAULT_API_PORT: u16 = 5080;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub locked: bool,
    pub topmost: bool,
    pub auto_start: bool,
    pub api_base_url: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            locked: false,
            topmost: false,
            auto_start: false,
            api_base_url: DEFAULT_API_BASE_URL.to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiEndpoint {
    pub base_url: String,
    pub port: u16,
}

/// 仅接受 `http://127.0.0.1[:port]` 或 `http://localhost[:port]`（允许末尾 `/`，规范化去掉）。
/// 拒绝 https、非回环主机、路径/查询串/片段、非法端口与凭据。
pub fn parse_loopback_endpoint(input: &str) -> Option<ApiEndpoint> {
    let trimmed = input.trim();
    let rest = trimmed.strip_prefix("http://")?;
    let rest = rest.trim_end_matches('/');
    if rest.is_empty()
        || rest.contains('/')
        || rest.contains('?')
        || rest.contains('#')
        || rest.contains('@')
    {
        return None;
    }

    let (host_part, port) = match rest.split_once(':') {
        Some((host, port_text)) => {
            if port_text.is_empty() || !port_text.chars().all(|ch| ch.is_ascii_digit()) {
                return None;
            }
            let port: u16 = port_text.parse().ok()?;
            if port == 0 {
                return None;
            }
            (host, port)
        }
        None => (rest, DEFAULT_API_PORT),
    };

    let host = host_part.to_ascii_lowercase();
    if host != "127.0.0.1" && host != "localhost" {
        return None;
    }

    let base_url = if rest.contains(':') {
        format!("http://{host}:{port}")
    } else {
        format!("http://{host}")
    };

    Some(ApiEndpoint { base_url, port })
}

pub fn normalize_api_base_url(input: &str) -> Option<String> {
    parse_loopback_endpoint(input).map(|endpoint| endpoint.base_url)
}

pub fn settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

impl Settings {
    /// 读取设置：不存在用默认值；JSON 损坏时备份为 `settings.json.bak` 并回默认值；
    /// `apiBaseUrl` 非法时回落默认值。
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
            Ok(mut settings) => {
                if let Some(normalized) = normalize_api_base_url(&settings.api_base_url) {
                    settings.api_base_url = normalized;
                } else {
                    logging::warn("settings.json 中 apiBaseUrl 不合法，已回落默认值");
                    settings.api_base_url = DEFAULT_API_BASE_URL.to_string();
                }
                settings
            }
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
        assert_eq!(settings.api_base_url, "http://127.0.0.1:5080");

        let json = serde_json::to_string(&settings).expect("serialize settings");
        assert!(json.contains("\"autoStart\":false"));
        assert!(json.contains("\"apiBaseUrl\":\"http://127.0.0.1:5080\""));
        assert!(!json.contains("auto_start"));
        assert!(!json.contains("api_base_url"));

        let parsed: Settings = serde_json::from_str(r#"{"locked":true,"topmost":true}"#)
            .expect("deserialize defaults");
        assert!(parsed.locked);
        assert!(parsed.topmost);
        assert!(!parsed.auto_start);
        assert_eq!(parsed.api_base_url, DEFAULT_API_BASE_URL);
    }

    #[test]
    fn validates_and_normalizes_loopback_api_base_url() {
        let endpoint = parse_loopback_endpoint("http://127.0.0.1:5080/").expect("valid loopback");
        assert_eq!(endpoint.base_url, "http://127.0.0.1:5080");
        assert_eq!(endpoint.port, 5080);
        assert_eq!(
            parse_loopback_endpoint("http://localhost").map(|e| (e.base_url, e.port)),
            Some(("http://localhost".to_string(), 5080))
        );
        assert_eq!(
            parse_loopback_endpoint("HTTP://localhost:6000").map(|e| (e.base_url, e.port)),
            None
        );
        assert_eq!(
            parse_loopback_endpoint("http://LOCALHOST:8080/").map(|e| (e.base_url, e.port)),
            Some(("http://localhost:8080".to_string(), 8080))
        );

        for invalid in [
            "https://127.0.0.1:5080",
            "http://0.0.0.0:5080",
            "http://192.168.1.10:5080",
            "http://127.0.0.1:5080/api",
            "http://127.0.0.1:5080?x=1",
            "http://127.0.0.1:5080#frag",
            "http://user:pass@127.0.0.1:5080",
            "http://127.0.0.1:0",
            "http://127.0.0.1:70000",
            "http://127.0.0.1:abc",
            "http://localhost:",
            "",
            "127.0.0.1:5080",
        ] {
            assert!(
                parse_loopback_endpoint(invalid).is_none(),
                "should reject {invalid}"
            );
        }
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
    fn invalid_api_url_falls_back_on_load_and_save_roundtrips() {
        let path = temp_settings_path("roundtrip");
        fs::write(
            &path,
            r#"{"locked":true,"topmost":false,"autoStart":true,"apiBaseUrl":"http://evil.example:5080"}"#,
        )
        .expect("write settings");

        let loaded = Settings::load(&path);
        assert_eq!(loaded.api_base_url, DEFAULT_API_BASE_URL);
        assert!(loaded.locked);
        assert!(loaded.auto_start);

        let mut saved = loaded.clone();
        saved.locked = false;
        saved.topmost = true;
        saved.api_base_url = "http://localhost:6000/".to_string();
        saved.save(&path).expect("save settings");
        let loaded_again = Settings::load(&path);
        assert!(loaded_again.topmost);
        assert!(!loaded_again.locked);
        assert_eq!(loaded_again.api_base_url, "http://localhost:6000");
        assert_eq!(
            settings_file_path(path.parent().expect("parent")),
            path,
            "settings path helper should join settings.json"
        );
        let _ = fs::remove_dir_all(path.parent().expect("parent"));
    }
}
