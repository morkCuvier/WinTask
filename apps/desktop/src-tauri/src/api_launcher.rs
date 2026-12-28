//! 后端探测 / 拉起 / 日志重定向 / Job Object 回收。
//!
//! `ensure_api` 通过异步互斥锁保证 single-flight；只回收自己拉起的子进程，
//! 外部已运行的 API 直接复用且不关闭。端口优先 5080，被占用时自动选择空闲端口；
//! 发布模式优先使用安装包内置的 `api/node.exe`，缺失时回退系统 Node.js 22+。

use std::ffi::{OsStr, c_void};
use std::fs::{self, OpenOptions};
use std::net::{Ipv4Addr, TcpListener};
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
use crate::settings::DEFAULT_API_PORT;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const API_LOG_MAX_BYTES: u64 = 5 * 1024 * 1024;
const PROBE_TIMEOUT_MS: u64 = 800;
const POLL_INTERVAL_MS: u64 = 200;
const POLL_ATTEMPTS: u32 = 40;
const NODE_MISSING_MESSAGE: &str = "未检测到 Node.js 22+，请先安装后重试";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiStatus {
    pub running: bool,
    pub owned: bool,
    pub message: Option<String>,
    /// 本次运行实际使用的 API 基址（camelCase 序列化为 baseUrl）；重试后端口变化时前端据此更新。
    pub base_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Endpoint {
    port: u16,
    base_url: String,
}

impl Endpoint {
    fn for_port(port: u16) -> Self {
        Self {
            port,
            base_url: format!("http://127.0.0.1:{port}"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct NodeRuntime {
    program: PathBuf,
    is_bundled: bool,
}

fn status(endpoint: &Endpoint, running: bool, owned: bool, message: Option<String>) -> ApiStatus {
    ApiStatus {
        running,
        owned,
        message,
        base_url: endpoint.base_url.clone(),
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
    endpoint: Option<Endpoint>,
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

/// 内置 Node 存在即优先使用；否则回退系统 Node 并校验主版本 ≥ 22。
fn select_node_runtime(
    bundled: Option<PathBuf>,
    system_version: Option<String>,
) -> Result<NodeRuntime, String> {
    if let Some(program) = bundled {
        return Ok(NodeRuntime {
            program,
            is_bundled: true,
        });
    }
    match system_version.as_deref().and_then(parse_node_major) {
        Some(major) if major >= 22 => Ok(NodeRuntime {
            program: PathBuf::from("node"),
            is_bundled: false,
        }),
        _ => Err(NODE_MISSING_MESSAGE.to_string()),
    }
}

/// 优先返回 preferred 端口，被占用时由系统分配一个空闲回环端口。
fn pick_free_port(preferred: u16) -> Result<u16, String> {
    if TcpListener::bind((Ipv4Addr::LOCALHOST, preferred)).is_ok() {
        return Ok(preferred);
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|err| err.to_string())?;
    listener
        .local_addr()
        .map(|addr| addr.port())
        .map_err(|err| err.to_string())
}

fn hidden_command(program: impl AsRef<OsStr>) -> Command {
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

/// 失败重试时丢弃已选端口，下次重新探测/选择。
fn cleanup_and_reset_endpoint(inner: &mut LauncherInner) {
    cleanup_locked(inner);
    inner.endpoint = None;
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

/// 解析本次运行使用的 API 端点：缓存优先；其次复用 5080 上健康的外部 WinTask API；
/// 否则 5080 可用就用 5080，被占用则由系统分配空闲端口。调用方必须持有 gate。
async fn resolve_endpoint(state: &ApiLauncherState) -> Result<Endpoint, String> {
    if let Some(endpoint) = state
        .inner
        .lock()
        .expect("api launcher lock poisoned")
        .endpoint
        .clone()
    {
        return Ok(endpoint);
    }

    // 仅开发模式复用 5080 上已运行的外部 WinTask API（pnpm dev:api）；
    // 发布版始终拉起自带 API，保证数据写入用户数据目录并触发启动备份。
    let preferred = Endpoint::for_port(DEFAULT_API_PORT);
    if cfg!(debug_assertions) && probe_health(&preferred.base_url).await {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        inner.endpoint = Some(preferred.clone());
        return Ok(preferred);
    }

    let port = pick_free_port(DEFAULT_API_PORT)?;
    let endpoint = Endpoint::for_port(port);
    let mut inner = state.inner.lock().expect("api launcher lock poisoned");
    inner.endpoint = Some(endpoint.clone());
    Ok(endpoint)
}

async fn ensure_api_inner(
    app: &AppHandle,
    state: &ApiLauncherState,
    endpoint: &Endpoint,
) -> ApiStatus {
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
        return status(endpoint, true, existing_owned, None);
    }

    {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        cleanup_locked(&mut inner);
    }

    // 发布模式优先使用随包内置的 node.exe；开发模式始终使用系统 Node 跑 tsx。
    let bundled = if cfg!(debug_assertions) {
        None
    } else {
        app.path()
            .resource_dir()
            .ok()
            .map(|dir| dir.join("api").join("node.exe"))
            .filter(|path| path.is_file())
    };
    let system_version = if bundled.is_none() {
        run_node_version()
    } else {
        None
    };
    let node = match select_node_runtime(bundled, system_version) {
        Ok(node) => node,
        Err(message) => return status(endpoint, false, false, Some(message)),
    };

    let log_dir = match api_log_dir(app) {
        Ok(dir) => dir,
        Err(err) => {
            return status(
                endpoint,
                false,
                false,
                Some(format!("无法定位 API 日志目录：{err}")),
            );
        }
    };
    if let Err(err) = fs::create_dir_all(&log_dir) {
        return status(
            endpoint,
            false,
            false,
            Some(format!("无法创建 API 日志目录：{err}")),
        );
    }
    let log_path = log_dir.join("api.log");
    rotate_api_log(&log_path);
    let log_file = match OpenOptions::new().create(true).append(true).open(&log_path) {
        Ok(file) => file,
        Err(err) => {
            return status(
                endpoint,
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
            return status(
                endpoint,
                false,
                false,
                Some(format!("无法重定向 API 日志：{err}")),
            );
        }
    };

    let mut command = hidden_command(&node.program);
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
            Err(err) => return status(endpoint, false, false, Some(err)),
        };
        let data_dir = match app.path().app_data_dir().map_err(|err| err.to_string()) {
            Ok(dir) => dir,
            Err(err) => return status(endpoint, false, false, Some(err)),
        };
        if let Err(err) = fs::create_dir_all(&data_dir) {
            return status(
                endpoint,
                false,
                false,
                Some(format!("无法创建数据目录 {}：{err}", data_dir.display())),
            );
        }
        command.arg("dist/server.js");
        command.env("MIGRATIONS_DIR", resource_api.join("drizzle"));
        command.env("DATABASE_FILE", data_dir.join("wintask.db"));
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
            let mut inner = state.inner.lock().expect("api launcher lock poisoned");
            cleanup_and_reset_endpoint(&mut inner);
            return status(
                endpoint,
                false,
                false,
                Some(format!(
                    "无法启动任务服务（请查看 {}）：{err}",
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
            let mut inner = state.inner.lock().expect("api launcher lock poisoned");
            cleanup_and_reset_endpoint(&mut inner);
            logging::error(format!("创建 API 子进程 Job Object 失败: {err}"));
            return status(
                endpoint,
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
        "已拉起本地 API 子进程（port={}, node={} {}, log={}）",
        endpoint.port,
        if node.is_bundled { "内置" } else { "系统" },
        node.program.display(),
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
            cleanup_and_reset_endpoint(&mut inner);
            return status(
                endpoint,
                false,
                false,
                Some(format!("任务服务启动失败，请查看 {}", log_path.display())),
            );
        }

        if probe_health(&endpoint.base_url).await {
            return status(endpoint, true, true, None);
        }
    }

    {
        let mut inner = state.inner.lock().expect("api launcher lock poisoned");
        cleanup_and_reset_endpoint(&mut inner);
    }
    status(
        endpoint,
        false,
        false,
        Some(format!("任务服务启动超时，请查看 {}", log_path.display())),
    )
}

/// 幂等 single-flight：解析端点 → 探测 → 需要时拉起 → 轮询到就绪或失败（约 8s 上限）。
pub async fn ensure_api(app: AppHandle) -> ApiStatus {
    let state = app.state::<ApiLauncherState>();
    let _guard = state.gate.lock().await;
    let endpoint = match resolve_endpoint(&state).await {
        Ok(endpoint) => endpoint,
        Err(err) => {
            return ApiStatus {
                running: false,
                owned: false,
                message: Some(format!("无法选择本地 API 端口：{err}")),
                base_url: String::new(),
            };
        }
    };
    ensure_api_inner(&app, &state, &endpoint).await
}

/// 返回本次运行实际使用的 API 基址；必要时触发端口解析，但不会拉起 API。
pub async fn api_base_url(app: &AppHandle) -> Result<String, String> {
    let state = app.state::<ApiLauncherState>();
    let _guard = state.gate.lock().await;
    resolve_endpoint(&state)
        .await
        .map(|endpoint| endpoint.base_url)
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
    inner.endpoint = None;
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn prefers_bundled_node_and_falls_back_to_system_node() {
        let bundled = PathBuf::from(r"C:\app\api\node.exe");
        let runtime = select_node_runtime(Some(bundled.clone()), None).expect("bundled node");
        assert!(runtime.is_bundled);
        assert_eq!(runtime.program, bundled);

        let runtime = select_node_runtime(None, Some("v24.19.0".to_string())).expect("system node");
        assert!(!runtime.is_bundled);
        assert_eq!(runtime.program, PathBuf::from("node"));

        assert!(select_node_runtime(None, Some("v20.11.1".to_string())).is_err());
        assert!(select_node_runtime(None, None).is_err());
    }

    #[test]
    fn picks_a_free_port_when_preferred_is_busy() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).expect("bind random busy port");
        let busy_port = listener.local_addr().expect("busy addr").port();
        let free = pick_free_port(busy_port).expect("free port");
        assert_ne!(free, 0);
        assert_ne!(free, busy_port);
    }

    #[test]
    fn formats_loopback_base_url() {
        let endpoint = Endpoint::for_port(6123);
        assert_eq!(endpoint.port, 6123);
        assert_eq!(endpoint.base_url, "http://127.0.0.1:6123");
    }
}
