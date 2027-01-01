// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
//! 后端日志 —— 用户实测出问题时能把日志文件发回来定位, 不用靠猜。
//!
//! 方案: `tracing` + `tracing-appender` 按天轮转, 写到 app 数据目录的 `logs/`
//! 子目录, 文件名 `image-filter.YYYY-MM-DD.log`(本地日期), 启动时清理 7 天前的。
//! 同时输出到 stdout(dev 时终端可见; Windows release 无控制台, 写失败被忽略)。
//!
//! 为什么不用 tauri-plugin-log: 它的 `LogDir` 落在 `app_log_dir`(Windows 是
//! LocalAppData 下), 不是 app 数据目录; 轮转按文件大小、文件名不含日期,
//! 与"按天轮转 + 保留 7 天"对不上。tracing-appender 的 daily 轮转是原生的,
//! 且能在 setup 里拿到确切的 app 数据目录后初始化。
//!
//! 纪律:
//! - 日志只记操作与结果(计数、路径、错误原因), **不记照片内容**;
//! - 路径可以记(排障必需), 其它敏感信息(配对 token 等)绝不进日志;
//! - 日志系统自身失败(目录建不出来等)**绝不能**拖垮应用启动 —— 全部降级为无日志。

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::NaiveDate;
use tracing_subscriber::layer::SubscriberExt as _;
use tracing_subscriber::util::SubscriberInitExt as _;
use tracing_subscriber::Layer as _;

/// 日志文件名前缀/后缀。轮转后的完整名: `image-filter.2026-12-27.log`。
const LOG_PREFIX: &str = "image-filter";
const LOG_SUFFIX: &str = "log";
/// 保留天数: 启动时删除日期早于"今天 - 7 天"的日志文件。
const RETENTION_DAYS: i64 = 7;

/// 日志目录(初始化后记住, panic hook 直写兜底与"打开日志文件夹"要用)。
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// app 数据目录下的日志子目录。
pub fn log_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("logs")
}

/// 今天的日志文件路径。
fn today_log_file(dir: &Path, today: NaiveDate) -> PathBuf {
    dir.join(format!("{}.{}.{}", LOG_PREFIX, today.format("%Y-%m-%d"), LOG_SUFFIX))
}

/// 从日志文件名解析日期。只认 `image-filter.YYYY-MM-DD.log` 这一种形态,
/// 其它文件一律返回 None(清理时绝不误删用户放进来的别的文件)。
fn parse_log_date(file_name: &str) -> Option<NaiveDate> {
    let stem = file_name.strip_prefix(LOG_PREFIX)?.strip_prefix('.')?;
    let date_str = stem.strip_suffix(LOG_SUFFIX)?.strip_suffix('.')?;
    NaiveDate::parse_from_str(date_str, "%Y-%m-%d").ok()
}

/// 是否该删: 日期早于保留窗口(今天 - RETENTION_DAYS)才删, 边界那天保留。
fn is_expired(date: NaiveDate, today: NaiveDate) -> bool {
    (today - date).num_days() > RETENTION_DAYS
}

/// 清理过期日志, 返回删掉的文件数。任何一步失败都跳过 —— 清理是 best-effort,
/// 不许影响启动。
fn cleanup_old_logs(dir: &Path, today: NaiveDate) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(date) = parse_log_date(name) else { continue };
        if is_expired(date, today) && std::fs::remove_file(entry.path()).is_ok() {
            removed += 1;
        }
    }
    removed
}

/// 初始化日志系统。必须在 setup 里、其它业务之前调用。
/// 返回日志目录(哪怕初始化失败也返回, "打开日志文件夹"仍可打开空目录)。
pub fn init(app_data_dir: &Path) -> PathBuf {
    let dir = log_dir(app_data_dir);
    let _ = LOG_DIR.set(dir.clone());

    if let Err(e) = std::fs::create_dir_all(&dir) {
        eprintln!("[log] 日志目录创建失败, 本次运行无文件日志: {} ({})", dir.display(), e);
        return dir;
    }

    let today = chrono::Local::now().date_naive();
    let removed = cleanup_old_logs(&dir, today);

    let file_appender = tracing_appender::rolling::Builder::new()
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .filename_prefix(LOG_PREFIX)
        .filename_suffix(LOG_SUFFIX)
        .build(&dir);
    let file_appender = match file_appender {
        Ok(a) => a,
        Err(e) => {
            eprintln!("[log] 日志文件打开失败, 本次运行无文件日志: {}", e);
            return dir;
        }
    };

    // 文件层: 无 ANSI 颜色码(用户要把文件发回来, 颜色码只会添乱),
    // 时间戳用本地时间 RFC3339, 与文件名日期同一时区口径。
    let file_layer = tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_timer(tracing_subscriber::fmt::time::ChronoLocal::rfc_3339())
        .with_writer(file_appender)
        .with_filter(tracing_subscriber::filter::LevelFilter::INFO);
    // stdout 层: dev 终端可见。Windows release 无控制台, 写失败被 fmt 层忽略。
    let stdout_layer = tracing_subscriber::fmt::layer()
        .with_timer(tracing_subscriber::fmt::time::ChronoLocal::rfc_3339())
        .with_writer(std::io::stdout)
        .with_filter(tracing_subscriber::filter::LevelFilter::INFO);

    // try_init: 重复初始化(理论上不会)或已有 subscriber 时降级, 不 panic。
    if tracing_subscriber::registry()
        .with(file_layer)
        .with(stdout_layer)
        .try_init()
        .is_err()
    {
        eprintln!("[log] 日志 subscriber 初始化失败(可能已初始化), 继续运行");
        return dir;
    }
    // 把依赖里 log crate 的记录(tauri 等)也收进同一份日志。
    let _ = tracing_log::LogTracer::init();

    install_panic_hook();

    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        platform = std::env::consts::OS,
        arch = std::env::consts::ARCH,
        profile = if cfg!(debug_assertions) { "debug" } else { "release" },
        pid = std::process::id(),
        app_data_dir = %app_data_dir.display(),
        log_dir = %dir.display(),
        cleaned_old_logs = removed,
        "ImageFilter 启动"
    );
    dir
}

/// panic hook: 崩溃信息写入日志(走 tracing 一份 + 直写文件一份兜底 ——
/// panic 时进程可能马上退出, 直写保证这一行落盘), 再调原 hook 保留默认输出。
fn install_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "未知 panic".to_string()
        };
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "未知位置".to_string());
        let backtrace = std::backtrace::Backtrace::force_capture();
        tracing::error!(%location, %payload, "panic 崩溃\n{}", backtrace);
        append_direct(&format!(
            "[{}] ERROR panic 崩溃 location={} payload={}\n{}\n",
            chrono::Local::now().to_rfc3339(),
            location,
            payload,
            backtrace
        ));
        prev(info);
    }));
}

/// 直接 append 一行到今天的日志文件(panic 兜底)。失败静默。
fn append_direct(line: &str) {
    let Some(dir) = LOG_DIR.get() else { return };
    let path = today_log_file(dir, chrono::Local::now().date_naive());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
        let _ = f.flush();
    }
}

/// 良性取消: 切图时旧解码被新请求取代返回 `superseded`, 是正常行为不是失败,
/// 记 ERROR 只会吓人。只认精确的 `superseded`, 含该词的真实错误仍记 ERROR。
fn is_benign_cancellation(error: &str) -> bool {
    error.trim() == "superseded"
}

/// 命令层错误统一打点: Err 返回前端之前先记一条 error(良性取消降 debug,
/// 文件层过滤 INFO 起, 等于不落盘)。
/// 用法: `crate::applog::logged("import_photos", result)`。
pub fn logged<T, E: std::fmt::Display>(command: &str, result: Result<T, E>) -> Result<T, E> {
    if let Err(e) = &result {
        if is_benign_cancellation(&e.to_string()) {
            tracing::debug!(command, "命令被新请求取代");
        } else {
            tracing::error!(command, error = %e, "命令失败");
        }
    }
    result
}

/// 耗时人读格式: 毫秒数照给(可检索/可比对), 超过 1 秒再附秒数(一眼看懂量级)。
/// 例: `123ms` / `1.23s (1234ms)` / `125.00s (125000ms)`。
pub fn format_elapsed_ms(ms: u128) -> String {
    if ms < 1000 {
        format!("{}ms", ms)
    } else {
        format!("{:.2}s ({}ms)", ms as f64 / 1000.0, ms)
    }
}

/// 逐文件失败日志的采样上限: 一批几千张全失败时, 每张一条 warn 能把日志刷爆,
/// 而排障只需要前几条样本 + 结尾的汇总计数(各重命令的完成日志都带 failed 计数)。
pub const SAMPLE_LOG_LIMIT: usize = 20;

/// 第 `n` 次(从 1 数)同类逐文件事件要不要落一条样本日志。
pub fn should_log_sample(n: usize) -> bool {
    n >= 1 && n <= SAMPLE_LOG_LIMIT
}

/// [`logged`] 的计时版, 给重命令(导入/导出/扫描/分析…)用:
/// 成功记一条 info(命令名 + 耗时), 失败记 error(命令名 + 耗时 + 原因)。
/// 一条命令只多一行, 与命令内部的开始/汇总日志互补 —— 汇总说"结果如何",
/// 这一行说"整条命令在后端花了多久"(含 spawn_blocking 排队等汇总之外的部分)。
/// 用法: `crate::applog::logged_timed("import_photos", async move { ... }).await`
pub async fn logged_timed<T, E, F>(command: &str, fut: F) -> Result<T, E>
where
    E: std::fmt::Display,
    F: std::future::Future<Output = Result<T, E>>,
{
    let started = std::time::Instant::now();
    let result = fut.await;
    log_timed_outcome(command, started.elapsed().as_millis(), &result);
    result
}

/// [`logged_timed`] 的同步版(同步命令/阻塞函数用)。
pub fn logged_timed_sync<T, E, F>(command: &str, f: F) -> Result<T, E>
where
    E: std::fmt::Display,
    F: FnOnce() -> Result<T, E>,
{
    let started = std::time::Instant::now();
    let result = f();
    log_timed_outcome(command, started.elapsed().as_millis(), &result);
    result
}

fn log_timed_outcome<T, E: std::fmt::Display>(command: &str, elapsed_ms: u128, result: &Result<T, E>) {
    match result {
        Ok(_) => tracing::info!(
            command,
            elapsed_ms = elapsed_ms as u64,
            elapsed = %format_elapsed_ms(elapsed_ms),
            "命令完成"
        ),
        Err(e) if is_benign_cancellation(&e.to_string()) => tracing::debug!(
            command,
            elapsed_ms = elapsed_ms as u64,
            "命令被新请求取代"
        ),
        Err(e) => tracing::error!(
            command,
            elapsed_ms = elapsed_ms as u64,
            elapsed = %format_elapsed_ms(elapsed_ms),
            error = %e,
            "命令失败"
        ),
    }
}

/// 打开日志文件夹(设置面板按钮)。目录不存在就先建 —— 用户点它时
/// 至少能看到一个空目录, 而不是报错。
#[tauri::command]
pub fn open_log_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager as _;
    let result = (|| {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法定位 app 数据目录: {}", e))?;
        let dir = log_dir(&app_data_dir);
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败: {}", e))?;
        tracing::info!(log_dir = %dir.display(), "打开日志文件夹");
        crate::scanner::drives::open_folder(dir.to_string_lossy().to_string());
        Ok(())
    })();
    logged("open_log_folder", result)
}

/// 前端打点入口(自动更新检查结果等只有前端知道的事)。
/// 消息做长度截断与换行清理, 防日志注入/刷屏。
#[tauri::command]
pub fn write_frontend_log(level: String, message: String) {
    let cleaned: String = message
        .chars()
        .take(500)
        .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
        .collect();
    match level.as_str() {
        "error" => tracing::error!(target: "frontend", "{}", cleaned),
        "warn" => tracing::warn!(target: "frontend", "{}", cleaned),
        _ => tracing::info!(target: "frontend", "{}", cleaned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn parse_log_date_only_accepts_our_files() {
        assert_eq!(parse_log_date("image-filter.2026-12-27.log"), Some(d("2026-12-27")));
        // 不是我们的文件 / 形态不对: 一律 None, 清理时不会误删
        assert_eq!(parse_log_date("image-filter.log"), None);
        assert_eq!(parse_log_date("other.2026-12-27.log"), None);
        assert_eq!(parse_log_date("image-filter.2026-13-40.log"), None);
        assert_eq!(parse_log_date("image-filter.2026-12-27.log.bak"), None);
        assert_eq!(parse_log_date("notes.txt"), None);
    }

    #[test]
    fn expiry_boundary_keeps_seven_days() {
        let today = d("2026-12-27");
        assert!(!is_expired(today, today));
        assert!(!is_expired(d("2026-12-20"), today)); // 正好 7 天前: 保留
        assert!(is_expired(d("2026-12-19"), today)); // 8 天前: 删除
        assert!(!is_expired(d("2027-01-01"), today)); // 未来日期(改过系统时钟): 不删
    }

    #[test]
    fn cleanup_removes_only_expired_own_logs() {
        let dir = std::env::temp_dir().join(format!("imagefilter_log_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in [
            "image-filter.2026-12-27.log", // 今天
            "image-filter.2026-12-20.log", // 边界, 保留
            "image-filter.2026-12-19.log", // 过期
            "image-filter.2026-11-01.log", // 过期
            "keep-me.txt",                 // 不是日志, 不动
            "other.2020-01-01.log",        // 不是我们的日志, 不动
        ] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }

        let removed = cleanup_old_logs(&dir, d("2026-12-27"));
        assert_eq!(removed, 2);
        assert!(dir.join("image-filter.2026-12-27.log").exists());
        assert!(dir.join("image-filter.2026-12-20.log").exists());
        assert!(!dir.join("image-filter.2026-12-19.log").exists());
        assert!(dir.join("keep-me.txt").exists());
        assert!(dir.join("other.2020-01-01.log").exists());

        // 目录不存在: 不 panic, 返回 0
        assert_eq!(cleanup_old_logs(&dir.join("nope"), d("2026-12-27")), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn format_elapsed_ms_is_readable() {
        assert_eq!(format_elapsed_ms(0), "0ms");
        assert_eq!(format_elapsed_ms(123), "123ms");
        assert_eq!(format_elapsed_ms(999), "999ms");
        assert_eq!(format_elapsed_ms(1000), "1.00s (1000ms)");
        assert_eq!(format_elapsed_ms(1234), "1.23s (1234ms)");
        assert_eq!(format_elapsed_ms(125_000), "125.00s (125000ms)");
    }

    #[test]
    fn sample_logging_is_bounded() {
        assert!(!should_log_sample(0));
        assert!(should_log_sample(1));
        assert!(should_log_sample(SAMPLE_LOG_LIMIT));
        assert!(!should_log_sample(SAMPLE_LOG_LIMIT + 1));
        assert!(!should_log_sample(10_000));
    }

    #[test]
    fn logged_timed_sync_passes_through() {
        let ok: Result<i32, String> = logged_timed_sync("cmd", || Ok(7));
        assert_eq!(ok.unwrap(), 7);
        let err: Result<i32, String> = logged_timed_sync("cmd", || Err("boom".to_string()));
        assert_eq!(err.unwrap_err(), "boom");
    }

    #[tokio::test]
    async fn logged_timed_passes_through() {
        let ok: Result<i32, String> = logged_timed("cmd", async { Ok(7) }).await;
        assert_eq!(ok.unwrap(), 7);
        let err: Result<i32, String> =
            logged_timed("cmd", async { Err("boom".to_string()) }).await;
        assert_eq!(err.unwrap_err(), "boom");
    }

    #[test]
    fn benign_cancellation_only_exact_superseded() {
        assert!(is_benign_cancellation("superseded"));
        assert!(is_benign_cancellation(" superseded "));
        assert!(!is_benign_cancellation("superseded: decode failed"));
        assert!(!is_benign_cancellation("boom"));
        // 良性取消仍原样返回 Err, 前端靠它丢弃旧结果
        let err: Result<i32, String> = logged("get_full_image", Err("superseded".to_string()));
        assert_eq!(err.unwrap_err(), "superseded");
    }

    #[test]
    fn logged_passes_through_and_keeps_error() {
        let ok: Result<i32, String> = logged("cmd", Ok(42));
        assert_eq!(ok.unwrap(), 42);
        let err: Result<i32, String> = logged("cmd", Err("boom".to_string()));
        assert_eq!(err.unwrap_err(), "boom");
    }
}
