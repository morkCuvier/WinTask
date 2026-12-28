//! 后端探测 / 拉起 / 日志重定向 / Job Object 回收。
//!
//! `ensure_api` 通过异步互斥锁保证 single-flight；只回收自己拉起的子进程，
//! 外部已运行的 API 直接复用且不关闭。

use std::ffi::c_void;
use std::fs::{self, OpenOptions};
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows::core::PCWSTR;

use crate::logging;
use crate::settings::{Settings, parse_loopback_endpoint};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const API_LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
const PROBE_TIMEOUT_MS: u64 = 800;
const POLL_INTERVAL_MS: u64 = 200;
const POLL_ATTEMPTS: u32 = 40;
const INVALID_API_URL_MESSAGE: &str =
    "API 地址不合法，仅支持本机 http://127.0.0.1 或 http://localhost";
const NODE_MISSING_MESSAGE: &str = "未检测到 Node.js 22+，请先安装后重试";

#[derive(Debug, Clone, Serialize)]
pub struct ApiStatus {
    pub running: bool,
    pub owned: bool,
    pub message: Option<String>,
}

fn status(running: bool, owned: bool, message: Option<String>) -> ApiStatus {
    ApiStatus {
        running,
        owned,
        message,
    }
}

struct JobHandle(HANDLE);

// SAFETY: HANDLE 是内核对象句柄，可在进程内跨线程移动；JobHandle 的 Drop 会关闭它，
// 且只通过 ApiLauncherState.inner 的 Mutex 访问。
unsafe impl Send for JobHandle {}

impl Drop for JobHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            // SAFETY: 句柄有效且由本 JobHandle 独占，只在此处关闭一次。
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

#[derive(Default)]
struct LauncherInner {
    child: Option<Child>,
    job: Option<JobHandle>,
    owned: bool,
}

pub struct ApiLauncherState {
    gate: tokio::sync::Mutex<()>,
    inner: Mutex<LauncherInner>,
}

impl Default for ApiLauncherState {
    fn default() -> Self {
        Self {
            gate: tokio::sync::Mutex::new(()),
            inner: Mutex::new(LauncherInner::default()),
        }
    }
}

pub fn is_health_payload(value: &Value) -> bool {
    value.get("service").and_then(Value::as_str) == Some("wintask-api")
        && value.get("status").and_then(Value::as_str) == Some("ok")
}

pub fn parse_node_major(version: &str) -> Option<u32> {
    let trimmed = version.trim().trim_start_matches(['v', 'V']);
    trimmed.split('.').next()?.parse::<u32>().ok()
}

fn hidden_command(program: &str) -> Command {
    let mut command = Command::new(program);
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

fn run_node_version() -> Option<String> {
    let output = hidden_command("node").arg("--version").output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn create_job_for_child(child: &Child) -> Result<JobHandle, String> {
    // SAFETY: 所有 Win32 句柄与结构体均由本函数创建并在失败路径上正确释放/关闭。
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).map_err(|err| err.to_string())?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Err(err) = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) {
            let _ = CloseHandle(job);
            return Err(err.to_string());
        }
        let process = HANDLE(child.as_raw_handle());
        if let Err(err) = AssignProcessToJobObject(job, process) {
            let _ = CloseHandle(job);
            return Err(err.to_string());
        }
        Ok(JobHandle(job))
    }
}

fn cleanup_locked(inner: &mut LauncherInner) {
    if let Some(mut child) = inner.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    inner.job = None;
    inner.owned = false;
}

async fn probe_health(base_url: &str) -> bool {
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_millis(PROBE_TIMEOUT_MS))
        .build()
    {
        Ok(client) => client,
        Err(_) => return false,
    };
    let url = format!("{base_url}/api/health");
    match client.get(&url).send().await {
        Ok(response) if response.status().is_success() => match response.json::<Value>().await {
            Ok(value) => is_health_payload(&value),
            Err(_) => false,
        },
        _ => false,
    }
}

fn api_log_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_log_dir()
        .or_else(|_| app.path().app_config_dir())
        .map_err(|err| err.to_string())
}

fn rotate_api_log(path: &Path) {
    let too_large = fs::metadata(path)
        .map(|meta| meta.len() >= API_LOG_MAX_BYTES)
        .unwrap_or(false);
    if !too_large {
        return;
    }
    let backup = PathBuf::from(format!("{}.1", path.display()));
    let _ = fs::remove_file(&backup);
    let _ = fs::rename(path, backup);
}

/// 检查 api.env 是否已填写可用的 DATABASE_URL；测试库占位符不应阻塞发布版启动。
#[allow(dead_code)] // 发布模式路径与单测使用，开发构建不调用
fn has_usable_database_url(content: &str) -> bool {
    content.lines().any(|line| {
        let Some(value) = line.trim().strip_prefix("DATABASE_URL=") else {
            return false;
        };
        let value = value.trim();
        !value.is_empty() && !value.contains("<password>")
    })
}

#[cfg(not(debug_assertions))]
fn prepare_release_env(app: &AppHandle) -> Result<Option<String>, String> {
    let config_dir = app.path().app_config_dir().map_err(|err| err.to_string())?;
    let env_path = config_dir.join("api.env");
    if !env_path.exists() {
        let resource_api = app
            .path()
            .resource_dir()
            .map_err(|err| err.to_string())?
            .join("api");
        let template = resource_api.join("api.env.example");
        fs::create_dir_all(&config_dir).map_err(|err| err.to_string())?;
        fs::copy(&template, &env_path)
            .map_err(|err| format!("无法生成 API 配置文件模板 {}：{err}", env_path.display()))?;
        return Ok(Some(format!(
            "已生成 API 配置文件模板 {}，请填写 DATABASE_URL 后重试",
            env_path.display()
        )));
    }

    // 只校验 DATABASE_URL 自身是否填写；TEST_DATABASE_URL 的占位符不应阻塞发布版启动。
    let content = fs::read_to_string(&env_path)
        .map_err(|err| format!("无法读取 API 配置文件 {}：{err}", env_path.display()))?;
    if !has_usable_database_url(&content) {
        return Ok(Some(format!(
            "已生成 API 配置文件模板 {}，请填写 DATABASE_URL 后重试",
            env_path.display()
        )));
    }
    Ok(None)
}

#[cfg(debug_assertions)]
fn prepare_release_env(_app: &AppHandle) -> Result<Option<String>, String> {
    Ok(None)
}

async fn ensure_api_inner(app: &AppHandle, state: &ApiLauncherState) -> ApiStatus {
    let settings = {
        let settings_state = app.state::<Mutex<Settings>>();
        let guard = settings_state.lock().expect("settings lock poisoned");
        guard.clone()
    };

    let Some(endpoint) = parse_loopback_endpoint(&settings.api_base_url) else {
        return status(false, false, Some(INVALID_API_URL_MESSAGE.to_string()));
    };

    let existing_owned = {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        match inner.child.as_mut() {
            Some(child) => match child.try_wait() {
                Ok(None) => inner.owned,
                _ => {
                    cleanup_locked(&mut inner);
                    false
                }
            },
            None => {
                inner.owned = false;
                false
            }
        }
    };

    if probe_health(&endpoint.base_url).await {
        return status(true, existing_owned, None);
    }

    {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        cleanup_locked(&mut inner);
    }

    let Some(node_version) = run_node_version() else {
        return status(false, false, Some(NODE_MISSING_MESSAGE.to_string()));
    };
    let Some(major) = parse_node_major(&node_version) else {
        return status(false, false, Some(NODE_MISSING_MESSAGE.to_string()));
    };
    if major < 22 {
        return status(false, false, Some(NODE_MISSING_MESSAGE.to_string()));
    }

    if let Some(message) = match prepare_release_env(app) {
        Ok(message) => message,
        Err(message) => return status(false, false, Some(message)),
    } {
        return status(false, false, Some(message));
    }

    let log_dir = match api_log_dir(app) {
        Ok(dir) => dir,
        Err(err) => {
            return status(false, false, Some(format!("无法定位 API 日志目录：{err}")));
        }
    };
    if let Err(err) = fs::create_dir_all(&log_dir) {
        return status(false, false, Some(format!("无法创建 API 日志目录：{err}")));
    }
    let log_path = log_dir.join("api.log");
    rotate_api_log(&log_path);
    let log_file = match OpenOptions::new().create(true).append(true).open(&log_path) {
        Ok(file) => file,
        Err(err) => {
            return status(
                false,
                false,
                Some(format!(
                    "无法打开 API 日志文件 {}：{err}",
                    log_path.display()
                )),
            );
        }
    };
    let stderr_file = match log_file.try_clone() {
        Ok(file) => file,
        Err(err) => {
            return status(false, false, Some(format!("无法重定向 API 日志：{err}")));
        }
    };

    let mut command = hidden_command("node");
    let cwd: PathBuf;
    if cfg!(debug_assertions) {
        cwd = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../api");
        command.args(["--import", "tsx", "src/server.ts"]);
    } else {
        let resource_api = match app
            .path()
            .resource_dir()
            .map(|dir| dir.join("api"))
            .map_err(|err| err.to_string())
        {
            Ok(dir) => dir,
            Err(err) => return status(false, false, Some(err)),
        };
        let config_dir = match app.path().app_config_dir().map_err(|err| err.to_string()) {
            Ok(dir) => dir,
            Err(err) => return status(false, false, Some(err)),
        };
        command.arg("dist/server.js");
        command.env("ENV_FILE", config_dir.join("api.env"));
        command.env("MIGRATIONS_DIR", resource_api.join("drizzle"));
        cwd = resource_api;
    }

    command
        .current_dir(&cwd)
        .env("HOST", "127.0.0.1")
        .env("PORT", endpoint.port.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::from(log_file))
        .stderr(Stdio::from(stderr_file));

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(err) => {
            return status(
                false,
                false,
                Some(format!(
                    "无法启动任务服务（Node.js 22+ 是否已安装？请查看 {}）：{err}",
                    log_path.display()
                )),
            );
        }
    };

    let job = match create_job_for_child(&child) {
        Ok(job) => job,
        Err(err) => {
            let _ = child.kill();
            let _ = child.wait();
            logging::error(format!("创建 API 子进程 Job Object 失败: {err}"));
            return status(
                false,
                false,
                Some(format!("无法保护 API 子进程（Job Object）：{err}")),
            );
        }
    };

    {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        inner.child = Some(child);
        inner.job = Some(job);
        inner.owned = true;
    }
    logging::info(format!(
        "已拉起本地 API 子进程（port={}, log={}）",
        endpoint.port,
        log_path.display()
    ));

    for _ in 0..POLL_ATTEMPTS {
        tokio::time::sleep(Duration::from_millis(POLL_INTERVAL_MS)).await;

        let exited = {
            let mut inner = state.inner.lock().expect("api launcher lock poisoned");
            match inner.child.as_mut() {
                Some(child) => !matches!(child.try_wait(), Ok(None)),
                None => true,
            }
        };
        if exited {
            let mut inner = state.inner.lock().expect("api launcher lock poisoned");
            cleanup_locked(&mut inner);
            return status(
                false,
                false,
                Some(format!("任务服务启动失败，请查看 {}", log_path.display())),
            );
        }

        if probe_health(&endpoint.base_url).await {
            return status(true, true, None);
        }
    }

    {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        cleanup_locked(&mut inner);
    }
    status(
        false,
        false,
        Some(format!("任务服务启动超时，请查看 {}", log_path.display())),
    )
}

/// 幂等 single-flight：探测 → 需要时拉起 → 轮询到就绪或失败（约 8s 上限）。
pub async fn ensure_api(app: AppHandle) -> ApiStatus {
    let state = app.state::<ApiLauncherState>();
    let _guard = state.gate.lock().await;
    ensure_api_inner(&app, &state).await
}

/// 应用退出时调用：只结束自己拉起的 API 子进程；外部 API 不处理。
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<ApiLauncherState>() else {
        return;
    };
    let mut inner = state.inner.lock().expect("api launcher lock poisoned");
    if inner.owned
        && let Some(mut child) = inner.child.take()
    {
        let _ = child.kill();
        let _ = child.wait();
        logging::info("已回收自有 API 子进程");
    }
    inner.job = None;
    inner.owned = false;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::parse_loopback_endpoint;

    #[test]
    fn validates_health_payload_strictly() {
        let ok = serde_json::json!({"service": "wintask-api", "status": "ok"});
        assert!(is_health_payload(&ok));
        assert!(!is_health_payload(
            &serde_json::json!({"service": "other", "status": "ok"})
        ));
        assert!(!is_health_payload(
            &serde_json::json!({"service": "wintask-api", "status": "degraded"})
        ));
        assert!(!is_health_payload(&serde_json::json!({})));
        assert!(!is_health_payload(&serde_json::json!("ok")));
    }

    #[test]
    fn parses_node_major_version() {
        assert_eq!(parse_node_major("v24.19.0"), Some(24));
        assert_eq!(parse_node_major(" 22.0.0\n"), Some(22));
        assert_eq!(parse_node_major("V20.11.1"), Some(20));
        assert_eq!(parse_node_major("garbage"), None);
        assert_eq!(parse_node_major(""), None);
    }

    #[test]
    fn extracts_loopback_port_for_api_launcher() {
        let endpoint = parse_loopback_endpoint("http://127.0.0.1:5080/").expect("valid endpoint");
        assert_eq!(endpoint.port, 5080);
        assert_eq!(endpoint.base_url, "http://127.0.0.1:5080");
        let default_port = parse_loopback_endpoint("http://localhost").expect("default port");
        assert_eq!(default_port.port, 5080);
        let custom_port = parse_loopback_endpoint("http://localhost:6123").expect("custom port");
        assert_eq!(custom_port.port, 6123);
        assert!(parse_loopback_endpoint("https://localhost:5080").is_none());
    }

    #[test]
    fn accepts_only_filled_database_url_in_release_env() {
        assert!(has_usable_database_url(
            "DATABASE_URL=postgres://postgres@localhost:5432/wintask"
        ));
        assert!(has_usable_database_url(
            "DATABASE_URL=postgres://postgres@localhost:5432/wintask\nTEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/wintask_test"
        ));
        assert!(!has_usable_database_url(
            "DATABASE_URL=postgres://postgres:<password>@localhost:5432/wintask\nTEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/wintask_test"
        ));
        assert!(!has_usable_database_url(
            "TEST_DATABASE_URL=postgres://postgres@localhost:5432/wintask_test"
        ));
        assert!(!has_usable_database_url("DATABASE_URL=\n"));
        assert!(!has_usable_database_url(""));
    }
}
