// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
mod analyzer;
mod applog;
mod db;
mod exif_common;
mod importer;
mod jxl_dng;
mod lightroom;
mod mover;
mod raw_preview;
mod scanner;
pub mod server;
mod tinydng;
mod win_wic;
mod xmp;

use tauri::Manager;
use tauri::window::{Effect, EffectsBuilder};

/// 扩展 asset 协议访问范围 — 浏览设备/文件夹/选择目标目录时由前端调用,
/// 只允许用户实际浏览的路径, 代替 tauri.conf.json 中的全盘通配 scope
#[tauri::command]
fn allow_asset_dir(app: tauri::AppHandle, dir_path: String) -> Result<(), String> {
    crate::applog::logged("allow_asset_dir", (|| {
    use tauri::Manager;
    app.asset_protocol_scope()
        .allow_directory(dir_path, true)
        .map_err(|e| e.to_string())

    })())
}

#[tauri::command]
fn set_glass_bg(app: tauri::AppHandle, enabled: bool, dark: bool) -> Result<(), String> {
    crate::applog::logged("set_glass_bg", (|| {
    #[cfg(target_os = "windows")]
    {
        let Some(window) = app.get_webview_window("main") else {
            return Ok(());
        };
        if enabled {
            // 一律使用 Mica(失焦时系统自动回退为纯色, 不再额外处理)
            let effect = if dark { Effect::MicaDark } else { Effect::MicaLight };
            window
                .set_effects(EffectsBuilder::new().effect(effect).build())
                .map_err(|e| e.to_string())?;
        } else {
            window
                .set_effects(None::<tauri::utils::config::WindowEffectsConfig>)
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // macOS/Linux: Mica 不可用, 前端自动降级为不透明背景
        let _ = (app, enabled, dark);
    }
    tracing::info!(enabled, dark, "设置变更(后端): 毛玻璃背景");
    Ok(())

    })())
}

/// Mica 是 Windows 11(build >= 22000)才有的效果。
///
/// 边界核对: Win10 22H2 = 19045 ✓排除 · Windows Server 2022 = 20348 ✓排除(无 Mica)
///          · Win11 21H2 = 22000 ✓纳入 · 本机 26200 ✓纳入
///
/// 为什么抽成纯函数: 本机是 Win11, "Win10 上会怎样"这条分支**没法实机验证**,
/// 抽出来至少能把边界用单测钉死。
pub fn mica_supported_by_build(build: u32) -> bool {
    build >= 22000
}

/// 系统能力探测结果。字段名与前端 `OsCapabilities` 一一对应(serde camelCase)。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OsCapabilities {
    /// "windows" / "macos" / "linux"
    platform: &'static str,
    /// Windows 构建号。读不到时为 None —— 前端据此判定"探测失败", 从而**不改动**默认值。
    windows_build: Option<u32>,
    supports_mica: bool,
}

/// 把用户送到 macOS 的「完全磁盘访问权限」页面。
///
/// 为什么用一条命令而不是前端开 URL: `x-apple.systempreferences:` 是自定义 scheme,
/// Tauri 的 opener 插件要单独配 allow-list; 一条 `open` 更小也更好解释。
/// 非 macOS 直接返回错误 —— 前端已 catch, 不影响其他平台。
#[tauri::command]
fn open_macos_privacy_settings() -> Result<(), String> {
    crate::applog::logged("open_macos_privacy_settings", (|| {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
            .status()
            .map_err(|e| format!("无法打开系统设置: {e}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("该命令只在 macOS 上有意义".to_string())
    }

    })())
}

/// 启动时问一次: 这台机器的系统支持 Mica 吗?
///
/// 判据必须用**构建号**, 不能用 `ProductName`: Win11 出于兼容性不更新 ProductName
/// (本机实测 ProductName = "Windows 10 Pro for Workstations", 而真值是 Win11 25H2 / 26200),
/// 而 `navigator.userAgent` 对 Win10/Win11 都报 "Windows NT 10.0"。
///
/// 注意 `windows_build: None` 的语义: 它表示**探测失败**, 不是"不支持"。
/// 前端只在 windowsBuild 非 null 时才拿 supports_mica 当默认值 —— 否则一次注册表读取
/// 失败就会把 Win11 用户的玻璃默认关掉, 还把设置里的开关置灰。
#[tauri::command]
fn get_os_capabilities() -> OsCapabilities {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
        let build = crate::lightroom::win::reg_read_string(
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            Some("CurrentBuildNumber"),
        )
        .and_then(|s| s.trim().parse::<u32>().ok());

        OsCapabilities {
            platform: "windows",
            windows_build: build,
            supports_mica: build.map(mica_supported_by_build).unwrap_or(false),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // macOS/Linux: Mica 不存在。platform 非 "windows", 前端因此保持今天的行为
        // (默认开、不置灰) —— 见 docs/superpowers/specs/...-mica-os-default-design.md §6
        OsCapabilities {
            platform: std::env::consts::OS,
            windows_build: None,
            supports_mica: false,
        }
    }
}

// ── 图库服务(手机端访问) · Task 8 的 Tauri 接线 ─────────────────────────────
//
// 五条命令的共同纪律: **失败一律是 `Err(String)`, 绝不许 panic**。服务起不来
// (端口被占、token 不可用、随机数不可用、配置写不进去)只该让界面显示一句理由,
// 桌面端本身必须照常可用 —— 用户的首要约束是"别把桌面端弄坏"。

/// 状态快照。前端轮询/进设置页时调它。
#[tauri::command]
async fn get_server_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
) -> Result<server::ServerStatus, String> {
    crate::applog::logged("get_server_status", async move {
    server::status_of(&app, &state)

    }.await)
}

/// 开/关图库服务。**开启路径上的一切失败都只回 `Err`**, 桌面端不受影响。
///
/// 真正做事的顺序(含"落盘失败时端口必须照样放开"那一条)在 `server::set_enabled`:
/// 它只认一个目录, 于是那条路径能被单测**真的走一遍**(测试把配置路径指到一个写不进去的
/// 位置), 而不是靠读代码相信。这里只做一件事: 把 Tauri 的 app 数据目录翻译成一个 `&Path`。
///
/// `confirm_public`(M4′ Task 2): 用户在"当前网络是公用"那条警告下点了"仍要开启"时, 前端
/// 把它传成 `true`。**当前网络类别是 `Public` 而不带这个确认时, `set_enabled` 直接 `Err`
/// 且什么都不做** —— 公用网络上开启服务绝不允许静默发生(规格 §4.3)。这个参数由用户那一下
/// 点击产生, 不是一个"记住上次确认"的开关。
#[tauri::command]
async fn set_server_enabled(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    enabled: bool,
    confirm_public: bool,
) -> Result<server::ServerStatus, String> {
    crate::applog::logged("set_server_enabled", async move {
    server::set_enabled(state.inner(), &server::app_data_dir(&app)?, enabled, confirm_public).await

    }.await)
}

/// 本机"手机可能能用的地址"快照(M4′ Task 2): 私有地址候选 + 网卡名 + 网络类别 + 防火墙提示码。
///
/// 为什么不并进 `get_server_status`: 它是**探测**(枚举网卡 + 一次 COM 调用), 与"服务此刻
/// 在不在监听"是两件事, 前者的代价没必要加到每 4 秒一次的状态轮询上 —— 面板只在打开时与
/// 每次动作之后再问它。
///
/// **失败也只是空/未知**, 没有 `Err`: `detect_hints` 自己保证任何一步失败都退化成"这一项没有
/// 值"(见 `network.rs` 模块头), 所以前端拿到的永远是一份能渲染的快照。
///
/// `spawn_blocking`: 探测是同步的 Win32/COM 调用(毫秒级), 不该占着异步运行时的工作线程 ——
/// 那正是 `network.rs` 里 COM 初始化那一段要斤斤计较的原因。
#[tauri::command]
async fn get_server_network_hints() -> Result<server::network::NetHints, String> {
    crate::applog::logged("get_server_network_hints", async move {
    tauri::async_runtime::spawn_blocking(server::network::detect_hints)
        .await
        .map_err(|e| e.to_string())

    }.await)
}

/// 轮换配对 token。已有手机需要重新配对(规格 §5.2); 服务不用重启 —— 端点每次请求
/// 现读配置(`ServerState` 的注释)。
///
/// 实现体在 `server::rotate_token`: 那里能拿到**目录**(而不是 AppHandle), 于是"落盘失败 →
/// 内存按盘对齐"这条路径在单测里能被真的走一遍(见 `persist_or_realign`)。这里只做一件事:
/// 把 Tauri 的 app 数据目录翻译成一个 `&Path` —— 与 `set_server_enabled` 完全对称。
#[tauri::command]
async fn rotate_server_token(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
) -> Result<server::ServerStatus, String> {
    crate::applog::logged("rotate_server_token", async move {
    server::rotate_token(&state, &server::app_data_dir(&app)?).await

    }.await)
}

/// **开/关只读模式**(M4′ Task 3)。开 = 手机那边所有写操作都被拒(403 `forbiddenPath`),
/// 读操作照旧。
///
/// 实现体在 `server::set_read_only`: 它**不**碰服务生命周期 —— 拦截规则由路由中间件在每一次
/// 请求上现读配置, 所以开关是立刻生效的, 不必(也不该)为了它重启监听。
#[tauri::command]
async fn set_server_read_only(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    read_only: bool,
) -> Result<server::ServerStatus, String> {
    crate::applog::logged("set_server_read_only", async move {
    server::set_read_only(&state, &server::app_data_dir(&app)?, read_only).await

    }.await)
}

/// 配对二维码(M4′ Task 1)。**返回 `null` = 这次没有二维码**, 面板据此只说原因、不画图:
/// **服务没在监听**(Fix 1 —— 那时代码里能填的只有"配置端口", 而手机连的是**绑上的**端口,
/// 两者在端口被占时并不相同, 见 `server::pairing_qr`), 电脑此刻没有私有网段地址,
/// 或者配对码还没生成好(见 `server::pairing_of`)。
///
/// 为什么 `Option` 而不是一个空串 SVG: "没有二维码"是一个**真实且需要被解释**的状态,
/// 空串会把它伪装成"有, 但画不出来"。
///
/// 探测(网卡枚举 + 一次 NLM COM 查询)是**同步**的、约 19 ms, 所以走 `spawn_blocking`
/// —— 与 `get_server_network_hints` 同一条理由: 不占着异步运行时的工作线程。
#[tauri::command]
async fn get_server_pairing_qr(
    state: tauri::State<'_, server::ServerState>,
) -> Result<Option<server::PairingQr>, String> {
    crate::applog::logged("get_server_pairing_qr", async move {
    // `ServerState` 是 `Clone`(里面全是 `Arc`), 所以搬一份进阻塞任务即可。
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let hints = server::network::detect_hints();
        server::pairing_qr(&st, &hints)
    })
    .await
    .map_err(|e| e.to_string())

    }.await)
}

/// 最近的请求来源(M4′ Task 3 的"谁在连我")。**纯内存读**, 不碰磁盘、不碰网络。
///
/// 面板**手动刷新**即可(计划 §Task 3 Step 2: 不为它做实时刷新) —— 所以这条命令不进 4 秒轮询。
#[tauri::command]
async fn get_server_clients(
    state: tauri::State<'_, server::ServerState>,
) -> Result<server::routes::ClientsSnapshot, String> {
    crate::applog::logged("get_server_clients", async move {
    // 中毒也照用: 里面放的是"刚发生过的事实", 拿不到锁就整条丢掉会让这个列表莫名其妙空掉。
    Ok(state.clients.lock().unwrap_or_else(|e| e.into_inner()).snapshot())

    }.await)
}

// ── mDNS 配对(计划 §0.3): 六条命令 + 两种事件 ─────────────────────────────
//
// 与上面五条同一条纪律: 失败只是 `Err(String)`, 不 panic。实现体全在 `server` 模块里,
// 这样"窗口到期 / 落盘失败 / 状态机拒绝"这些路径能被单测真的走一遍。
//
// 返回 `void` 的四条命令用 `Result<(), String>` —— 前端拿到的 `Err` 是给人看的中文,
// 直接显示即可(见 `server::pair_error_message`)。

#[tauri::command]
fn open_pairing_window(
    state: tauri::State<'_, server::ServerState>,
) -> Result<server::pairing::PairingWindow, String> {
    crate::applog::logged("open_pairing_window", (|| {
    server::open_pairing_window(&state)

    })())
}

#[tauri::command]
fn close_pairing_window(state: tauri::State<'_, server::ServerState>) -> Result<(), String> {
    crate::applog::logged("close_pairing_window", (|| {
    server::close_pairing_window(&state)

    })())
}

#[tauri::command]
fn pairing_status(
    state: tauri::State<'_, server::ServerState>,
) -> Result<server::pairing::PairingStatus, String> {
    crate::applog::logged("pairing_status", (|| {
    server::pairing_status_of(&state)

    })())
}

#[tauri::command]
async fn approve_pairing(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    request_id: String,
) -> Result<(), String> {
    crate::applog::logged("approve_pairing", async move {
    server::approve_pairing(&state, &server::app_data_dir(&app)?, &request_id).await

    }.await)
}

#[tauri::command]
fn deny_pairing(
    state: tauri::State<'_, server::ServerState>,
    request_id: String,
) -> Result<(), String> {
    crate::applog::logged("deny_pairing", (|| {
    server::deny_pairing(&state, &request_id)

    })())
}

#[tauri::command]
async fn forget_paired_device(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    device_id: String,
) -> Result<(), String> {
    crate::applog::logged("forget_paired_device", async move {
    server::forget_paired_device(&state, &server::app_data_dir(&app)?, &device_id).await

    }.await)
}

/// 加入一个共享根。**只接受已存在的目录**(空 = 谁都访问不了, 是安全默认值)。
#[tauri::command]
async fn add_share(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    path: String,
) -> Result<Vec<String>, String> {
    crate::applog::logged("add_share", async move {
    server::add_share(&state, &server::app_data_dir(&app)?, &path).await

    }.await)
}

/// 移除一个共享根(按用户看到的那个字符串比较)。
#[tauri::command]
async fn remove_share(
    app: tauri::AppHandle,
    state: tauri::State<'_, server::ServerState>,
    path: String,
) -> Result<Vec<String>, String> {
    crate::applog::logged("remove_share", async move {
    server::remove_share(&state, &server::app_data_dir(&app)?, &path).await

    }.await)
}

/// `decisions-changed` 的发送端 —— **只有这里知道 Tauri**。
///
/// 为什么绕这一层(这是 Task 8 实测出来的, 不是洁癖): 单测与 `tests/` 的集成测试都会把
/// `server` 编进各自的**测试 exe**, 而测试 exe **没有** Tauri 给正式程序嵌的
/// `Microsoft.Windows.Common-Controls` v6 清单。`tauri::AppHandle` 一旦真的出现在测试可达的
/// 代码里(哪怕只是被 `drop`), 链接器就会把 Tauri 的窗口/WebView 那一层拉进来 —— 它 import 了
/// `comctl32.dll` 的 `TaskDialogIndirect` / `SetWindowSubclass` 这些**只有 v6 才导出**的函数,
/// 于是加载期直接 `STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139)`, **连 `cargo test` 都跑不起来**
/// (实测: 保留 `Option<AppHandle>` 字段 → 两个测试 exe 都起不来; 类型擦除后正常)。
/// 详见 `server::Notify`。
///
/// 这个函数只在 `run()` 的 setup 里被引用一次, 所以测试 exe 根本不会链接到它。
fn decisions_notifier(app: tauri::AppHandle) -> server::Notify {
    std::sync::Arc::new(move |paths: &[String]| {
        // Tauri v2 的 `emit` 定义在 `Emitter` trait 上: **不 use 就编译不过**。
        use tauri::Emitter as _;
        let _ = app.emit("decisions-changed", serde_json::json!({ "paths": paths }));
    })
}

/// 配对事件(`pairing-request` / `pairing-changed`)的发送端 —— 与 `decisions_notifier`
/// 完全同一条类型擦除纪律: **只有这里知道 Tauri**。
///
/// 两个事件的名字与负载是 §0.3 的冻结契约:
///   · `pairing-request` → `PendingPairing`(桌面端据此弹确认框);
///   · `pairing-changed` → `PairingStatus`(批准/拒绝/过期/移除后刷新列表)。
/// 手机「同步」请求(确认门)的发送端 —— 与上面两个通知端同一条类型擦除纪律。
fn sync_notifier(app: tauri::AppHandle) -> server::SyncNotify {
    std::sync::Arc::new(move |pending: server::sync::PendingSync| {
        use tauri::Emitter as _;
        let _ = app.emit("sync-request", pending);
    })
}

/// 桌面端挂载同步弹窗时补读一次: 只回**还活着**的待确认请求。
#[tauri::command]
fn sync_status(
    state: tauri::State<'_, server::ServerState>,
) -> Result<Option<server::sync::PendingSync>, String> {
    crate::applog::logged("sync_status", (|| {
    let mut store = state.sync.lock().map_err(|_| "同步状态暂不可用".to_string())?;
    Ok(store.current())

    })())
}

fn sync_error_message(e: server::sync::SyncError) -> String {
    match e {
        server::sync::SyncError::NotFound => "这条同步请求已经不存在或已过期".to_string(),
        server::sync::SyncError::BadRequest => "同步请求不合法".to_string(),
        server::sync::SyncError::RandomUnavailable => "系统随机数不可用".to_string(),
    }
}

/// 桌面端点「允许」—— 手机轮询到 approved 后才会真正推送/拉取。
#[tauri::command]
fn approve_sync(
    state: tauri::State<'_, server::ServerState>,
    request_id: String,
) -> Result<(), String> {
    crate::applog::logged("approve_sync", (|| {
    let mut store = state.sync.lock().map_err(|_| "同步状态暂不可用".to_string())?;
    let r = store.approve(&request_id).map_err(sync_error_message);
    if r.is_ok() {
        tracing::info!(request_id = %request_id, "手机同步已批准");
    }
    r

    })())
}

/// 桌面端点「拒绝」—— 手机只看到 denied，一个写请求都不会发。
#[tauri::command]
fn deny_sync(
    state: tauri::State<'_, server::ServerState>,
    request_id: String,
) -> Result<(), String> {
    crate::applog::logged("deny_sync", (|| {
    let mut store = state.sync.lock().map_err(|_| "同步状态暂不可用".to_string())?;
    let r = store.deny(&request_id).map_err(sync_error_message);
    if r.is_ok() {
        tracing::info!(request_id = %request_id, "手机同步已拒绝");
    }
    r

    })())
}

fn pairing_notifier(app: tauri::AppHandle) -> server::pairing::PairingNotify {
    std::sync::Arc::new(move |event: server::pairing::PairingEvent| {
        use tauri::Emitter as _;
        match event {
            server::pairing::PairingEvent::Request(pending) => {
                let _ = app.emit("pairing-request", pending);
            }
            server::pairing::PairingEvent::Changed(status) => {
                let _ = app.emit("pairing-changed", status);
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::mica_supported_by_build;

    #[test]
    fn mica_boundary() {
        // Win10 22H2 / Server 2022: 无 Mica
        assert!(!mica_supported_by_build(19045));
        assert!(!mica_supported_by_build(20348));
        // 边界两侧
        assert!(!mica_supported_by_build(21999));
        assert!(mica_supported_by_build(22000));
        // Win11 23H2 / 25H2
        assert!(mica_supported_by_build(22621));
        assert!(mica_supported_by_build(26200));
    }
}

/// 单实例的"重复启动"处理: 第二个进程把参数交给已有实例后立刻退出,
/// 已有实例把主窗口还原并聚焦到最前。
///
/// 只在 release 构建启用(`debug_assertions` 关闭): 插件按 tauri.conf.json 的
/// identifier(`com.imagefilter.app`)建互斥量, dev 构建和已安装的正式版共用同一个 id;
/// 若 dev 也启用, `npx tauri dev` 会被正在运行的正式版直接吞掉。dev 保持可多开。
#[cfg(not(debug_assertions))]
fn focus_main_window(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    tracing::info!("检测到重复启动, 已聚焦正在运行的主窗口");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // 单实例插件必须最先注册: 第二个实例要在其余插件/ setup 运行之前就被拦下。
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        focus_main_window(app);
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let app_handle = app.handle().clone();

            // 后端日志最先初始化: 后面任何一步出问题都进得了日志。
            // 日志自身失败只降级为无日志, 不拖垮启动(见 applog 模块头)。
            let app_data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app data dir");
            applog::init(&app_data_dir);

            // asset 协议默认 scope 为空([]), 启动时只放行缩略图/预览/全图缓存目录
            // (images.rs 的缓存目录: %LOCALAPPDATA%\image-filter 或 ~/.cache/image-filter)
            {
                use tauri::Manager;
                let cache_root = std::env::var("LOCALAPPDATA")
                    .map(std::path::PathBuf::from)
                    .ok()
                    .or_else(|| {
                        std::env::var("XDG_CACHE_HOME")
                            .ok()
                            .map(std::path::PathBuf::from)
                            .or_else(|| {
                                std::env::var("HOME").ok().map(|h| {
                                    std::path::PathBuf::from(h).join(".cache")
                                })
                            })
                    })
                    .unwrap_or_else(std::env::temp_dir)
                    .join("image-filter");
                let _ = app.asset_protocol_scope().allow_directory(cache_root, true);
            }

            let db_path = app_data_dir.join("image-filter.db");

            // Ensure parent directory exists
            if let Some(parent) = db_path.parent() {
                std::fs::create_dir_all(parent)?;
            }

            let pool = tauri::async_runtime::block_on(async {
                db::init_db(&db_path).await
            })?;

            tracing::info!(db_path = %db_path.display(), "数据库就绪");
            app_handle.manage(db::DbState { pool });

            // ── 图库服务(手机端访问): **默认关闭**, 只有配置里 enabled=true 才在启动时拉起 ──
            //
            // 这一段**绝不能**让 setup 失败、变慢或 panic（用户第一约束: 别把桌面端弄坏）:
            //   · `load` 只有回落, 没有 unwrap/expect —— 配置缺失/损坏 = 一份默认配置(关闭);
            //   · 默认配置**不含 token**, 所以这条路径根本不碰随机数(`getrandom` 失败点已移走);
            //   · 关闭时连服务任务都不 spawn: `wants_start` 为 false 就到此为止;
            //   · 开启时只在后台任务里尽力起服务, 失败留下一句可见的理由 + 一行 stderr，
            //     setup 立刻返回 —— 启动快慢与端口绑定的快慢无关。
            // `into_state_with_notifiers`(而不是 `_with_notify`): 正式运行**同时**要
            // `decisions-changed` 与配对事件, 并且只有这一条入口会给真的 mDNS 广播端。
            // 测试路径永远走 `into_state()`, 于是永远不会真的起组播(见 `ServerState::advertiser`)。
            let server_state = server::config::ServerConfig::load(&app_data_dir)
                .into_state_with_notifiers(
                    decisions_notifier(app_handle.clone()),
                    pairing_notifier(app_handle.clone()),
                    sync_notifier(app_handle.clone()),
                );
            let start_service_now = server::wants_start(&server_state);
            app_handle.manage(server_state.clone());

            // 插卡即时响应: Windows 设备插拔事件 → 前端刷新设备列表(轮询降为兜底)
            {
                let handle = app_handle.clone();
                scanner::drives::start_device_watcher(std::sync::Arc::new(move || {
                    tracing::info!("设备插拔事件, 刷新设备列表");
                    use tauri::Emitter as _;
                    let _ = handle.emit("drives-changed", ());
                }));
            }
            if !start_service_now {
                tracing::info!("手机伴侣未开启(配置为关闭, 启动时不监听)");
            }
            if start_service_now {
                let dir = app_data_dir.clone();
                tauri::async_runtime::spawn(async move {
                    match server::boot(server_state, &dir).await {
                        Ok(Some(p)) => tracing::info!(url = %server::primary_url(p), "图库服务已监听"),
                        Ok(None) => {}
                        // 失败**只**留日志与 `ServerStatus.lastError`: 桌面端照常可用。
                        Err(e) => tracing::error!(error = %e, "图库服务启动失败(桌面端不受影响)"),
                    }
                });
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            allow_asset_dir,
            applog::open_log_folder,
            applog::write_frontend_log,
            set_glass_bg,
            get_os_capabilities,
            open_macos_privacy_settings,
            db::get_import_history,
            db::count_import_history,
            db::get_rules,
            db::save_rule,
            scanner::drives::detect_drives,
            scanner::drives::open_folder,
            scanner::drives::eject_drive,
            scanner::browse::browse_directory,
            scanner::browse::count_folders,
            scanner::browse::scan_directory,
            scanner::exif::get_exif,
            scanner::images::get_thumbnail_path,
            scanner::images::get_full_image,
            scanner::images::get_preview_image,
            scanner::images::batch_thumbnails,
            scanner::images::cache_stats,
            scanner::images::cache_clear,
            scanner::images::cache_trim,
            importer::import_photos,
            importer::export_picks,
            analyzer::analyze_photos,
            analyzer::find_duplicates,
            analyzer::stop_analysis,
            // Phase 5 · XMP 边车(评分/色标跟着文件走)。三个命令见 src/xmp.rs 文件头。
            xmp::read_decisions,
            xmp::write_decisions,
            xmp::probe_xmp_target,
            // Phase 7 · Lightroom Classic 衔接(模式 2: 打开导入对话框)。
            // 只探测与启动, 不驱动 LrC —— 见 src/lightroom.rs 文件头。
            lightroom::probe_lightroom,
            lightroom::send_to_lightroom,
            lightroom::force_close_lightroom,
            lightroom::is_dir_empty,
            // Phase 8 · 图库服务(手机端访问)的生命周期与配置。**默认关闭**,
            // 用户显式开启后才监听(见 `server` 模块头与 `setup` 里的接线)。
            get_server_status,
            set_server_enabled,
            get_server_network_hints,
            rotate_server_token,
            add_share,
            remove_share,
            // M4′ Task 1 / Task 3: 配对二维码、只读模式、"谁在连我"。
            get_server_pairing_qr,
            set_server_read_only,
            get_server_clients,
            // mDNS 配对(计划 §0.3): 窗口、状态、批准/拒绝、忘记设备。
            open_pairing_window,
            close_pairing_window,
            pairing_status,
            approve_pairing,
            deny_pairing,
            forget_paired_device,
            // 手机「同步」确认门(计划 A): 请求 → 桌面弹窗 → 允许/拒绝。
            sync_status,
            approve_sync,
            deny_sync,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
