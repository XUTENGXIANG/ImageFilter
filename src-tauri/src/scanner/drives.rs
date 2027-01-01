// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
#[cfg(target_os = "windows")]
use inspect_path::inspect_path;
use serde::Serialize;

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DriveInfo {
    pub mount_point: String,
    pub drive_type: String,
    pub label: String,
    pub available: bool,
}

/// Get Windows volume label for a drive (e.g., "CANON_DC" for D:\)
#[cfg(target_os = "windows")]
fn volume_label(mount: &str) -> String {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    let path_str = format!("{}\\\\", mount);
    let path: Vec<u16> = path_str.encode_utf16().chain(std::iter::once(0)).collect();
    let mut buf = vec![0u16; 128];
    #[link(name = "kernel32")]
    extern "system" {
        fn GetVolumeInformationW(
            root: *const u16,
            name: *mut u16, name_len: u32,
            serial: *mut u32, max_len: *mut u32, flags: *mut u32,
            fs_name: *mut u16, fs_len: u32,
        ) -> i32;
    }
    unsafe {
        if GetVolumeInformationW(path.as_ptr(), buf.as_mut_ptr(), buf.len() as u32,
            std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(),
            std::ptr::null_mut(), 0) != 0
        {
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            return OsString::from_wide(&buf[..len]).to_string_lossy().to_string();
        }
    }
    String::new()
}

#[cfg(target_os = "macos")]
fn volume_label(_mount: &str) -> String {
    String::new() // 卷名在 detect_drives_macos 中用目录名
}

/// Open folder in OS file manager。启动失败必须回 Err —— 静默吞掉会让前端
/// 以为已经打开了(用户点了没反应、无从排查)。
#[tauri::command]
pub fn open_folder(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    return Err("该平台不支持打开文件夹".into());
    #[cfg(any(target_os = "windows", target_os = "macos", target_os = "linux"))]
    std::process::Command::new(program)
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开文件夹失败: {}", e))
}

/// 安全弹出可移动设备 — 完整 IOCTL 序列 (与资源管理器"弹出"一致)
/// CreateFile(GENERIC_READ|GENERIC_WRITE) → LOCK → DISMOUNT → MEDIA_REMOVAL → EJECT
#[tauri::command]
pub fn eject_drive(mount_point: String) -> Result<(), String> {
    tracing::info!(mount_point = %mount_point, "弹出设备开始");
    crate::applog::logged("eject_drive", (|| {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows::core::PCWSTR;

        let letter = mount_point.trim_end_matches('\\');
        let vol_path = format!("\\\\.\\{}", letter);
        let wide: Vec<u16> = OsStr::new(&vol_path).encode_wide().chain(Some(0)).collect();

        let handle = unsafe {
            windows::Win32::Storage::FileSystem::CreateFileW(
                PCWSTR::from_raw(wide.as_ptr()),
                (windows::Win32::Foundation::GENERIC_READ | windows::Win32::Foundation::GENERIC_WRITE).0,
                windows::Win32::Storage::FileSystem::FILE_SHARE_READ
                    | windows::Win32::Storage::FileSystem::FILE_SHARE_WRITE
                    | windows::Win32::Storage::FileSystem::FILE_SHARE_DELETE,
                None,
                windows::Win32::Storage::FileSystem::OPEN_EXISTING,
                windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .map_err(|e| format!("打开卷失败: {}", e))?;
        if handle.is_invalid() {
            return Err(format!("打开卷失败: 句柄无效"));
        }

        let mut ret: u32 = 0;
        let mut ioctl = |code: u32| -> bool {
            unsafe {
                windows::Win32::System::IO::DeviceIoControl(
                    handle,
                    code,
                    None,
                    0,
                    None,
                    0,
                    Some(&mut ret),
                    None,
                )
            }
            .is_ok()
        };

        // FSCTL_LOCK_VOLUME: 有文件打开时第一次可能失败, MSDN 建议短暂重试
        let mut locked = false;
        for _ in 0..10 {
            if ioctl(0x0009_0018) { locked = true; break; }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        if !locked { unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); } return Err("锁卷失败（设备被占用?请关闭正在访问该卡的程序）".into()); }
        if !ioctl(0x0009_0020) {
            let _ = ioctl(0x0009_001C); // FSCTL_UNLOCK_VOLUME: 失败路径别把卷锁死
            unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); }
            return Err("卸载卷失败".into());
        }
        // IOCTL_STORAGE_MEDIA_REMOVAL 必须传 PREVENT_MEDIA_REMOVAL{FALSE} 结构体,
        // 传空缓冲等于没调用(旧代码的问题, 交接文档 P1-3)。结构体只有一个 BOOLEAN。
        let prevent: u8 = 0;
        let mut ret2: u32 = 0;
        let _ = unsafe {
            windows::Win32::System::IO::DeviceIoControl(
                handle,
                0x002D_4804,
                Some(&prevent as *const u8 as *const core::ffi::c_void),
                1,
                None,
                0,
                Some(&mut ret2),
                None,
            )
        };
        let ejected = ioctl(0x002D_4808);

        unsafe { let _ = windows::Win32::Foundation::CloseHandle(handle); };

        if ejected {
            tracing::info!(mount_point = %mount_point, "弹出设备成功");
            Ok(())
        } else {
            Err("弹出失败（设备可能不支持热插拔）".into())
        }
    }

    #[cfg(target_os = "macos")]
    {
        // macOS: diskutil eject <卷名>
        let vol = mount_point.trim_end_matches('/');
        let name = vol.rsplit('/').next().unwrap_or("");
        match std::process::Command::new("diskutil").args(["eject", name]).status() {
            Ok(s) if s.success() => {
                tracing::info!(mount_point = %mount_point, "弹出设备成功");
                Ok(())
            }
            _ => Err("弹出失败".into()),
        }
    }

    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        let _ = mount_point;
        Err("该平台暂不支持弹出设备".into())
    }

    })())
}

/// Detect all drives, removable drives first
#[tauri::command]
pub fn detect_drives() -> Vec<DriveInfo> {
    #[cfg(target_os = "windows")]
    let drives = detect_drives_windows();
    #[cfg(target_os = "macos")]
    let drives = detect_drives_macos();
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let drives: Vec<DriveInfo> = Vec::new();

    // 插卡识别打点: 本命令被前端轮询, 只在可移动设备集合变化时记一条,
    // 否则日志会被轮询刷满。集合签名 = 挂载点+卷标排序拼接。
    {
        use std::sync::Mutex;
        static LAST_REMOVABLE: Mutex<Option<String>> = Mutex::new(None);
        let mut removable: Vec<String> = drives
            .iter()
            .filter(|d| d.drive_type == "removable")
            .map(|d| format!("{} ({})", d.mount_point, d.label))
            .collect();
        removable.sort();
        let signature = removable.join(", ");
        if let Ok(mut last) = LAST_REMOVABLE.lock() {
            if last.as_deref() != Some(signature.as_str()) {
                tracing::info!(removable = %signature, "可移动设备变化");
                *last = Some(signature);
            }
        }
    }
    drives
}

#[cfg(target_os = "windows")]
fn detect_drives_windows() -> Vec<DriveInfo> {
    let mut drives = Vec::new();

    for letter in 'A'..='Z' {
        let mount = format!("{}:\\", letter);
        let path = std::path::Path::new(&mount);
        if !path.exists() {
            continue;
        }

        if let Ok(info) = inspect_path(path) {
            let drive_type = if info.is_removable() {
                "removable"
            } else if info.is_fixed() {
                "fixed"
            } else if info.is_remote() {
                "network"
            } else if info.is_cdrom() {
                "cdrom"
            } else if info.is_ramdisk() {
                "ramdisk"
            } else {
                "unknown"
            };

            let is_removable = info.is_removable();
            let vol_name = volume_label(&mount);
            let label = if vol_name.is_empty() {
                format!("{}{}", mount, if is_removable { " (可移动)" } else { "" })
            } else {
                format!("{} ({}){}", vol_name, &mount[..1], if is_removable { " 可移动" } else { "" })
            };

            drives.push(DriveInfo {
                mount_point: mount,
                drive_type: drive_type.to_string(),
                label,
                available: true,
            });
        }
    }

    drives.sort_by(|a, b| {
        let a_rem = a.drive_type == "removable";
        let b_rem = b.drive_type == "removable";
        b_rem.cmp(&a_rem).then_with(|| a.mount_point.cmp(&b.mount_point))
    });

    drives
}

/// macOS: 枚举 /Volumes 下的已挂载卷
#[cfg(target_os = "macos")]
fn detect_drives_macos() -> Vec<DriveInfo> {
    let mut drives = Vec::new();
    if let Ok(entries) = std::fs::read_dir("/Volumes") {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // 跳过隐藏卷(如 .timemachine)
            if name.starts_with('.') { continue; }
            // 系统启动盘默认名为 "Macintosh HD", 排除以免误弹系统盘
            if name == "Macintosh HD" { continue; }
            drives.push(DriveInfo {
                mount_point: entry.path().to_string_lossy().to_string(),
                drive_type: "removable".into(), // macOS 挂载卷按可移动处理
                label: name.clone(),
                available: true,
            });
        }
    }
    drives
}

/// 插卡即时响应: Windows 上监听设备插拔事件, 变化时回调 notify(前端据此刷新设备列表)。
/// 非 Windows 为空操作, 前端保留低频轮询兜底。notify 只做"发事件", 不阻塞。
pub fn start_device_watcher(notify: std::sync::Arc<dyn Fn() + Send + Sync>) {
    #[cfg(target_os = "windows")]
    win_watch::start(notify);
    #[cfg(not(target_os = "windows"))]
    let _ = notify;
}

#[cfg(target_os = "windows")]
mod win_watch {
    use std::sync::{Arc, OnceLock};

    static NOTIFY: OnceLock<Arc<dyn Fn() + Send + Sync>> = OnceLock::new();

    const WM_DEVICECHANGE: u32 = 0x0219;
    const DBT_DEVICEARRIVAL: usize = 0x8000;
    const DBT_DEVICEREMOVECOMPLETE: usize = 0x8004;

    #[repr(C)]
    struct Guid { d1: u32, d2: u16, d3: u16, d4: [u8; 8] }
    // GUID_DEVINTERFACE_VOLUME {53f5630d-b6bf-11d0-94f2-00a0c91efb8b}
    const GUID_DEVINTERFACE_VOLUME: Guid = Guid {
        d1: 0x53f5630d, d2: 0xb6bf, d3: 0x11d0,
        d4: [0x94, 0xf2, 0x00, 0xa0, 0xc9, 0x1e, 0xfb, 0x8b],
    };

    #[repr(C)]
    struct DevBroadcastDeviceInterfaceW {
        size: u32,
        device_type: u32,
        reserved: u32,
        class_guid: Guid,
        name: [u16; 1],
    }

    #[repr(C)]
    struct WndClassW {
        style: u32,
        wnd_proc: Option<unsafe extern "system" fn(isize, u32, usize, isize) -> isize>,
        cls_extra: i32,
        wnd_extra: i32,
        instance: isize,
        icon: isize,
        cursor: isize,
        background: isize,
        menu_name: *const u16,
        class_name: *const u16,
    }

    #[repr(C)]
    struct Msg {
        hwnd: isize,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt_x: i32,
        pt_y: i32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterClassW(cls: *const WndClassW) -> u16;
        fn CreateWindowExW(ex_style: u32, class: *const u16, name: *const u16, style: u32,
            x: i32, y: i32, w: i32, h: i32, parent: isize, menu: isize,
            instance: isize, param: *mut core::ffi::c_void) -> isize;
        fn DefWindowProcW(hwnd: isize, msg: u32, w: usize, l: isize) -> isize;
        fn GetMessageW(msg: *mut Msg, hwnd: isize, min: u32, max: u32) -> i32;
        fn TranslateMessage(msg: *const Msg) -> i32;
        fn DispatchMessageW(msg: *const Msg) -> isize;
        fn RegisterDeviceNotificationW(hwnd: isize, filter: *mut core::ffi::c_void, flags: u32) -> isize;
    }

    unsafe extern "system" fn wnd_proc(hwnd: isize, msg: u32, w: usize, l: isize) -> isize {
        if msg == WM_DEVICECHANGE && (w == DBT_DEVICEARRIVAL || w == DBT_DEVICEREMOVECOMPLETE) {
            if let Some(notify) = NOTIFY.get() {
                notify();
            }
            return 1;
        }
        DefWindowProcW(hwnd, msg, w, l)
    }

    pub fn start(notify: Arc<dyn Fn() + Send + Sync>) {
        if NOTIFY.set(notify).is_err() {
            return; // 只启动一次
        }
        std::thread::spawn(|| unsafe {
            let class_name: Vec<u16> = "ImageFilterDeviceWatch\0".encode_utf16().collect();
            let cls = WndClassW {
                style: 0,
                wnd_proc: Some(wnd_proc),
                cls_extra: 0,
                wnd_extra: 0,
                instance: 0,
                icon: 0,
                cursor: 0,
                background: 0,
                menu_name: std::ptr::null(),
                class_name: class_name.as_ptr(),
            };
            if RegisterClassW(&cls) == 0 {
                return;
            }
            // HWND_MESSAGE(-3): 纯消息窗口, 不可见
            let hwnd = CreateWindowExW(0, class_name.as_ptr(), std::ptr::null(), 0,
                0, 0, 0, 0, -3, 0, 0, std::ptr::null_mut());
            if hwnd == 0 {
                return;
            }
            let mut filter = DevBroadcastDeviceInterfaceW {
                size: std::mem::size_of::<DevBroadcastDeviceInterfaceW>() as u32,
                device_type: 5, // DBT_DEVTYP_DEVICEINTERFACE
                reserved: 0,
                class_guid: GUID_DEVINTERFACE_VOLUME,
                name: [0],
            };
            // DEVICE_NOTIFY_WINDOW_HANDLE = 0
            if RegisterDeviceNotificationW(hwnd, &mut filter as *mut _ as *mut _, 0) == 0 {
                return;
            }
            let mut msg = Msg { hwnd: 0, message: 0, w_param: 0, l_param: 0, time: 0, pt_x: 0, pt_y: 0 };
            while GetMessageW(&mut msg, 0, 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
    }
}
