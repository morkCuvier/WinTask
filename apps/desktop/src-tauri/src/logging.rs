//! 轻量文件日志：写入应用日志目录的 `wintask.log`，单文件 5 MB、保留 3 份备份。
//! 不记录任务标题/描述、数据库密码等敏感内容。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;
const KEEP_BACKUPS: u32 = 3;

static LOG_FILE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn log_slot() -> &'static Mutex<Option<PathBuf>> {
    LOG_FILE.get_or_init(|| Mutex::new(None))
}

pub fn init(log_dir: PathBuf) {
    if let Err(err) = fs::create_dir_all(&log_dir) {
        eprintln!("[WinTask] 创建日志目录失败: {err}");
        return;
    }
    let path = log_dir.join("wintask.log");
    let mut slot = log_slot().lock().expect("log slot lock poisoned");
    *slot = Some(path);
}

fn backup_path(path: &Path, index: u32) -> PathBuf {
    PathBuf::from(format!("{}.{index}", path.display()))
}

fn rotate_if_needed(path: &Path) {
    let too_large = fs::metadata(path)
        .map(|meta| meta.len() >= MAX_LOG_BYTES)
        .unwrap_or(false);
    if !too_large {
        return;
    }

    let _ = fs::remove_file(backup_path(path, KEEP_BACKUPS));
    for index in (1..KEEP_BACKUPS).rev() {
        let from = backup_path(path, index);
        let to = backup_path(path, index + 1);
        if from.exists() {
            let _ = fs::rename(from, to);
        }
    }
    let _ = fs::rename(path, backup_path(path, 1));
}

fn write_line(level: &str, message: &str) {
    let path = {
        let slot = log_slot().lock().expect("log slot lock poisoned");
        slot.clone()
    };

    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);

    let Some(path) = path else {
        eprintln!("[{now_ms}] [{level}] {message}");
        return;
    };

    rotate_if_needed(&path);
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "[{now_ms}] [{level}] {message}");
    }
}

pub fn info(message: impl AsRef<str>) {
    write_line("INFO", message.as_ref());
}

pub fn warn(message: impl AsRef<str>) {
    write_line("WARN", message.as_ref());
}

pub fn error(message: impl AsRef<str>) {
    write_line("ERROR", message.as_ref());
}
