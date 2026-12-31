// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
//! Finder 网格的安全文件操作: 重命名 / 移动 / 复制。
//!
//! 纪律(每一条都有单测盯着):
//!   1. **绝不覆盖** —— 目标(或边车目标)已存在就报错, 一个字节都不动;
//!      复制用 `create_new` 落盘, 不是会截断已有文件的 `fs::copy`。
//!   2. **边车随行且先验后动** —— 同 stem 的 `.xmp` / `.XMP` 跟着主文件走;
//!      主文件与边车的目标**全部预检通过**才开始动手, 边车目标冲突时整项不执行
//!      (与 `mover.rs` 的"先移照片、边车没跟上报半成功"不同: 那是手机端协议,
//!      这里是桌面端操作, 能整项拒绝就不留半成功)。
//!   3. **防穿越** —— 新名只许是单个文件名组件: 分隔符 / `..` / 非法字符 /
//!      Windows 保留名一律拒绝; 目标路径永远是"已校验目录 + 单个文件名"。
//!   4. **跨卷移动不丢源** —— `rename` 失败时退化为"复制 + 校验大小 + 删源",
//!      校验不过就删掉自己刚复制的半成品、源文件原样保留。
//!   5. **没有删除命令** —— 本模块的删除只出现在两种内部场景: 移动语义里
//!      校验通过后的删源、以及回滚自己刚复制的半成品。
//!
//! 日志只记操作、路径与计数, 不记文件内容(见 `applog` 模块头)。

use serde::Serialize;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Instant;

/// 批量移动/复制的逐项结果, 与请求顺序一一对应。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOpResult {
    /// 源路径(原样回显, 前端靠它对回网格里的那一项)。
    pub src: String,
    /// 目标路径。冲突/失败时也是"本来想去的地方"(能算出来时), 算不出来为空串。
    pub dest: String,
    pub ok: bool,
    /// 失败原因(给人看的中文); 成功为 `None`。
    pub error: Option<String>,
}

impl FileOpResult {
    fn ok(src: &Path, dest: &Path) -> Self {
        Self {
            src: src.to_string_lossy().to_string(),
            dest: dest.to_string_lossy().to_string(),
            ok: true,
            error: None,
        }
    }

    fn err(src: &Path, dest: Option<&Path>, msg: impl Into<String>) -> Self {
        Self {
            src: src.to_string_lossy().to_string(),
            dest: dest.map(|d| d.to_string_lossy().to_string()).unwrap_or_default(),
            ok: false,
            error: Some(msg.into()),
        }
    }
}

/// 目标是否已被占用。用 `symlink_metadata` 而不是 `Path::exists()`:
/// 后者跟随符号链接, 悬空链接会被当成"不存在"而被悄悄顶掉(同 `mover.rs`)。
fn path_taken(p: &Path) -> bool {
    p.symlink_metadata().is_ok()
}

/// Windows 保留设备名(不分大小写, 带扩展名也算, 如 `CON.txt`)。
fn is_reserved_name(stem_before_first_dot: &str) -> bool {
    let upper = stem_before_first_dot.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (upper.len() == 4
            && (upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.as_bytes()[3].is_ascii_digit()
            && upper.as_bytes()[3] != b'0')
}

/// 校验重命名的新名。`src_has_ext` = 源是带扩展名的文件时, 新名扩展名不许为空
/// (可以改, 但不能改没了 —— 照片没了扩展名就打不开了)。
fn validate_new_name(new_name: &str, src_has_ext: bool) -> Result<(), String> {
    if new_name.trim().is_empty() {
        return Err("新名称不能为空".to_string());
    }
    // 首尾空格 / 结尾的点在 Windows 上会被系统悄悄剥掉, 落盘的名字与请求的不一致,
    // 边车 stem 也会跟着错位 —— 直接拒绝, 不替用户改名。
    if new_name != new_name.trim() || new_name.ends_with('.') {
        return Err("新名称首尾不能有空格, 也不能以点结尾".to_string());
    }
    if new_name == "." || new_name == ".." {
        return Err("新名称不合法".to_string());
    }
    // 单个文件名组件: 分隔符(含 Windows 的反斜杠)与非法字符一律拒绝, 防路径穿越。
    if new_name.chars().any(|c| {
        matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            || (c as u32) < 0x20
            || c as u32 == 0x7f
    }) {
        return Err("新名称含有非法字符".to_string());
    }
    if new_name.chars().count() > 255 {
        return Err("新名称太长(最多 255 个字符)".to_string());
    }
    let before_first_dot = new_name.split('.').next().unwrap_or(new_name);
    if is_reserved_name(before_first_dot) {
        return Err("新名称是系统保留名, 不能使用".to_string());
    }
    if src_has_ext {
        match new_name.rsplit_once('.') {
            // 无扩展名 / 扩展名为空 / 主名为空(如 `.jpg`)
            None => return Err("新名称必须保留扩展名(可以改, 不能去掉)".to_string()),
            Some((stem, ext)) if stem.is_empty() || ext.is_empty() => {
                return Err("新名称的主名和扩展名都不能为空".to_string());
            }
            Some(_) => {}
        }
    }
    Ok(())
}

/// 同 stem 的 XMP 边车候选(源侧): `{stem}.xmp` 与 `{stem}.XMP`。
/// 只做路径推导, 是否存在由调用方查。源本身是 .xmp 时没有边车(它就是边车)。
fn sidecar_sources(src: &Path) -> Vec<PathBuf> {
    let is_xmp = src
        .extension()
        .map(|e| e.eq_ignore_ascii_case("xmp"))
        .unwrap_or(false);
    if is_xmp {
        return Vec::new();
    }
    let (Some(parent), Some(stem)) = (src.parent(), src.file_stem()) else {
        return Vec::new();
    };
    let stem = stem.to_string_lossy();
    ["xmp", "XMP"]
        .iter()
        .map(|ext| parent.join(format!("{stem}.{ext}")))
        .collect()
}

/// 实际存在的边车(常规文件)。大小写不敏感的文件系统上 `.xmp` 与 `.XMP`
/// 会指向同一个文件, 按规范化路径去重, 免得同一份边车动两次。
fn existing_sidecars(src: &Path) -> Vec<PathBuf> {
    let mut seen: Vec<PathBuf> = Vec::new();
    let mut out = Vec::new();
    for cand in sidecar_sources(src) {
        let Ok(meta) = cand.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let key = cand.canonicalize().unwrap_or_else(|_| cand.clone());
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(cand);
    }
    out
}

/// 复制单个文件到尚不存在的目标, 复制后校验大小。失败时删掉半成品。
/// 用 `create_new`: 目标在预检后被别人抢先创建时报错, 而不是截断覆盖。
fn copy_file_no_overwrite(src: &Path, dest: &Path) -> Result<u64, String> {
    let src_len = src
        .metadata()
        .map_err(|e| format!("读取源文件信息失败: {e}"))?
        .len();
    let mut input = std::fs::File::open(src).map_err(|e| format!("打开源文件失败: {e}"))?;
    // 先单独创建目标: create_new 失败 = 目标已存在(别人的文件), 直接报错,
    // 绝不能走下面的"删半成品"清理 —— 那会把预先存在的文件删掉。
    let mut output = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)
        .map_err(|e| format!("创建目标文件失败: {e}"))?;
    let result = (|| -> Result<u64, String> {
        let copied = std::io::copy(&mut input, &mut output)
            .map_err(|e| format!("复制失败: {e}"))?;
        // 移动语义随后要删源: 先把数据真正刷到盘上再谈校验。
        output.flush().map_err(|e| format!("写入目标文件失败: {e}"))?;
        output.sync_all().map_err(|e| format!("写入目标文件失败: {e}"))?;
        drop(output);
        let dest_len = dest
            .metadata()
            .map_err(|e| format!("读取目标文件信息失败: {e}"))?
            .len();
        if copied != src_len || dest_len != src_len {
            return Err(format!(
                "复制后大小校验不一致(源 {src_len} 字节, 目标 {dest_len} 字节)"
            ));
        }
        Ok(copied)
    })();
    match result {
        Ok(n) => {
            // 权限跟随源文件(与 fs::copy 一致); 失败不算复制失败。
            if let Ok(meta) = src.metadata() {
                let _ = std::fs::set_permissions(dest, meta.permissions());
            }
            Ok(n)
        }
        Err(e) => {
            // 半成品是我们刚创建的, 删掉它, 不给用户留一个残缺文件冒充复制成功。
            let _ = std::fs::remove_file(dest);
            Err(e)
        }
    }
}

/// 递归复制目录(不覆盖)。返回 (文件数, 总字节)。目录内的符号链接不跟随:
/// 跟随可能把目录外的东西复制进来, 直接报错让整项失败、回滚半成品。
fn copy_dir_no_overwrite(src: &Path, dest: &Path) -> Result<(u64, u64), String> {
    std::fs::create_dir(dest).map_err(|e| format!("创建目标文件夹失败: {e}"))?;
    let result = (|| -> Result<(u64, u64), String> {
        let mut files = 0u64;
        let mut bytes = 0u64;
        let entries =
            std::fs::read_dir(src).map_err(|e| format!("读取源文件夹失败: {e}"))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("读取源文件夹失败: {e}"))?;
            let entry_src = entry.path();
            let entry_dest = dest.join(entry.file_name());
            let ft = entry
                .file_type()
                .map_err(|e| format!("读取源文件信息失败: {e}"))?;
            if ft.is_symlink() {
                return Err(format!(
                    "文件夹内含有符号链接 {}, 不复制",
                    entry.file_name().to_string_lossy()
                ));
            } else if ft.is_dir() {
                let (f, b) = copy_dir_no_overwrite(&entry_src, &entry_dest)?;
                files += f;
                bytes += b;
            } else if ft.is_file() {
                bytes += copy_file_no_overwrite(&entry_src, &entry_dest)?;
                files += 1;
            }
        }
        Ok((files, bytes))
    })();
    if result.is_err() {
        remove_own_copy(dest, true);
    }
    result
}

/// 源目录的 (文件数, 总字节), 移动退化路径删源前与复制结果对账。
fn dir_totals(src: &Path) -> Result<(u64, u64), String> {
    let mut files = 0u64;
    let mut bytes = 0u64;
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取源文件夹失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取源文件夹失败: {e}"))?;
        let ft = entry
            .file_type()
            .map_err(|e| format!("读取源文件信息失败: {e}"))?;
        if ft.is_dir() {
            let (f, b) = dir_totals(&entry.path())?;
            files += f;
            bytes += b;
        } else if ft.is_file() {
            files += 1;
            bytes += entry
                .metadata()
                .map_err(|e| format!("读取源文件信息失败: {e}"))?
                .len();
        }
    }
    Ok((files, bytes))
}

/// 复制一个条目(文件或目录)并校验。目标必须尚不存在。
fn copy_entry(src: &Path, dest: &Path, is_dir: bool) -> Result<(), String> {
    if is_dir {
        copy_dir_no_overwrite(src, dest).map(|_| ())
    } else {
        copy_file_no_overwrite(src, dest).map(|_| ())
    }
}

/// 尽力清掉只读属性(回滚/删源前用): 只读文件在 Windows 上删不掉,
/// 而复制过来的半成品可能带着源文件的只读权限。
fn clear_readonly(p: &Path, is_dir: bool) {
    if let Ok(meta) = p.symlink_metadata() {
        let mut perms = meta.permissions();
        if perms.readonly() {
            perms.set_readonly(false);
            let _ = std::fs::set_permissions(p, perms);
        }
    }
    if is_dir {
        if let Ok(entries) = std::fs::read_dir(p) {
            for entry in entries.flatten() {
                let ft = entry.file_type().ok();
                clear_readonly(&entry.path(), ft.map(|t| t.is_dir()).unwrap_or(false));
            }
        }
    }
}

/// 删除我们自己刚复制出来的条目(回滚用)。尽力而为, 失败静默 ——
/// 调用方已经在报错了, 回滚失败只会让错误信息更难懂; 路径会进日志。
fn remove_own_copy(p: &Path, is_dir: bool) {
    clear_readonly(p, is_dir);
    let r = if is_dir {
        std::fs::remove_dir_all(p)
    } else {
        std::fs::remove_file(p)
    };
    if let Err(e) = r {
        tracing::warn!(path = %p.display(), error = %e, "finder_ops 回滚半成品失败");
    }
}

/// 移动一个条目: 先 `rename`(同卷原子), 失败则退化为复制+校验+删源(跨卷)。
/// 退化路径校验不过时源原样保留; 复制成功但删源失败时明确报错(两边都有),
/// 绝不假装移动成功。
fn move_entry(src: &Path, dest: &Path, is_dir: bool) -> Result<(), String> {
    if std::fs::rename(src, dest).is_ok() {
        return Ok(());
    }
    // rename 失败可能是跨卷, 也可能是目标被抢先创建/源被占用。
    // 复制走 create_new, 目标已存在会直接报错, 不会覆盖。
    if is_dir {
        let expected = dir_totals(src)?;
        let got = copy_dir_no_overwrite(src, dest)?;
        if got != expected {
            remove_own_copy(dest, true);
            return Err(format!(
                "移动校验不一致(源 {} 个文件 {} 字节, 目标 {} 个文件 {} 字节), 源已保留",
                expected.0, expected.1, got.0, got.1
            ));
        }
    } else {
        copy_file_no_overwrite(src, dest)?;
    }
    clear_readonly(src, is_dir);
    let removed = if is_dir {
        std::fs::remove_dir_all(src)
    } else {
        std::fs::remove_file(src)
    };
    removed.map_err(|e| {
        format!(
            "已复制到 {}, 但删除源 {} 失败: {e}(两边都有, 请手动处理)",
            dest.display(),
            src.display()
        )
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BatchOp {
    Move,
    Copy,
}

impl BatchOp {
    fn label(self) -> &'static str {
        match self {
            BatchOp::Move => "移动",
            BatchOp::Copy => "复制",
        }
    }
}

/// 校验目标目录: 必须存在且是目录。返回规范化路径(包含关系判断用它,
/// 消掉 `..` 与符号链接, 同 `server::paths::ensure_within` 的口径)。
fn validate_dest_dir(dest_dir: &Path) -> Result<PathBuf, String> {
    if dest_dir.as_os_str().is_empty() {
        return Err("目标文件夹不能为空".to_string());
    }
    let canon = dest_dir
        .canonicalize()
        .map_err(|_| "目标文件夹不存在".to_string())?;
    if !canon.is_dir() {
        return Err("目标不是文件夹".to_string());
    }
    Ok(canon)
}

/// 批量移动/复制的单项处理。`dest_dir` 是用户看到的路径(结果回显用它),
/// `dest_canon` 是规范化路径(安全判断用它)。
fn batch_one(
    op: BatchOp,
    src: &Path,
    dest_dir: &Path,
    dest_canon: &Path,
) -> FileOpResult {
    let Some(name) = src.file_name() else {
        return FileOpResult::err(src, None, "路径没有文件名");
    };
    let dest = dest_dir.join(name);

    let Ok(src_meta) = src.symlink_metadata() else {
        return FileOpResult::err(src, Some(&dest), "源文件不存在");
    };
    if src_meta.file_type().is_symlink() {
        return FileOpResult::err(src, Some(&dest), "不支持移动或复制符号链接");
    }
    let is_dir = src_meta.is_dir();
    if !is_dir && !src_meta.is_file() {
        return FileOpResult::err(src, Some(&dest), "不支持的文件类型");
    }
    let Ok(src_canon) = src.canonicalize() else {
        return FileOpResult::err(src, Some(&dest), "源文件不存在");
    };

    // 已经在目标文件夹里: 目标就是它自己。
    if src_canon.parent() == Some(dest_canon) {
        return FileOpResult::err(src, Some(&dest), "已在目标文件夹中");
    }
    // 文件夹不能移/复制到自身或自己的子文件夹里(会无限递归/把自己吞掉)。
    if is_dir && dest_canon.starts_with(&src_canon) {
        return FileOpResult::err(
            src,
            Some(&dest),
            format!("不能{}到自身或子文件夹内", op.label()),
        );
    }
    // 绝不覆盖。
    if path_taken(&dest) {
        return FileOpResult::err(src, Some(&dest), "目标位置已有同名文件, 未覆盖");
    }

    // 边车计划: 全部预检, 任一冲突整项不执行。
    let mut sidecars: Vec<(PathBuf, PathBuf)> = Vec::new();
    if !is_dir {
        for sc_src in existing_sidecars(src) {
            let Some(sc_name) = sc_src.file_name() else { continue };
            let sc_dest = dest_dir.join(sc_name);
            if path_taken(&sc_dest) {
                return FileOpResult::err(
                    src,
                    Some(&dest),
                    format!(
                        "边车 {} 在目标位置已有同名文件, 未{}",
                        sc_name.to_string_lossy(),
                        op.label()
                    ),
                );
            }
            sidecars.push((sc_src, sc_dest));
        }
    }

    // 主文件先行。
    let main_result = match op {
        BatchOp::Move => move_entry(src, &dest, is_dir),
        BatchOp::Copy => copy_entry(src, &dest, is_dir),
    };
    if let Err(e) = main_result {
        return FileOpResult::err(src, Some(&dest), e);
    }

    // 边车随行。任一失败: 回滚主文件与已完成的边车, 整项报失败 ——
    // 桌面端不留"照片走了评分没跟上"的半成功。
    let mut done_sidecars: Vec<&(PathBuf, PathBuf)> = Vec::new();
    for pair in &sidecars {
        let r = match op {
            BatchOp::Move => move_entry(&pair.0, &pair.1, false),
            BatchOp::Copy => copy_entry(&pair.0, &pair.1, false),
        };
        if let Err(e) = r {
            // 回滚: 移动的移回去, 复制的删掉副本。回滚本身失败时把两个位置都说清。
            let mut rollback_notes = Vec::new();
            for (sc_src, sc_dest) in done_sidecars.iter().rev() {
                let rb = match op {
                    BatchOp::Move => move_entry(sc_dest, sc_src, false),
                    BatchOp::Copy => {
                        remove_own_copy(sc_dest, false);
                        Ok(())
                    }
                };
                if rb.is_err() {
                    rollback_notes.push(format!("边车留在 {}", sc_dest.display()));
                }
            }
            let rb_main = match op {
                BatchOp::Move => move_entry(&dest, src, is_dir),
                BatchOp::Copy => {
                    remove_own_copy(&dest, is_dir);
                    Ok(())
                }
            };
            if rb_main.is_err() {
                rollback_notes.push(format!("主文件留在 {}", dest.display()));
            }
            let mut msg = format!("边车{}失败: {e}", op.label());
            if !rollback_notes.is_empty() {
                msg.push_str(&format!("; 回滚未完全成功: {}", rollback_notes.join("、")));
            }
            return FileOpResult::err(src, Some(&dest), msg);
        }
        done_sidecars.push(pair);
    }

    FileOpResult::ok(src, &dest)
}

fn batch_blocking(op: BatchOp, paths: &[PathBuf], dest_dir: &Path) -> Vec<FileOpResult> {
    let started = Instant::now();
    let dest_canon = match validate_dest_dir(dest_dir) {
        Ok(c) => c,
        Err(e) => {
            // 目标目录不合法: 每一项都报同一个原因, 前端逐项展示, 不整批抛错。
            tracing::warn!(
                op = op.label(),
                dest_dir = %dest_dir.display(),
                count = paths.len(),
                error = %e,
                "finder_ops 目标目录不合法"
            );
            return paths
                .iter()
                .map(|src| {
                    let dest = src.file_name().map(|n| dest_dir.join(n));
                    FileOpResult::err(src, dest.as_deref(), e.clone())
                })
                .collect();
        }
    };

    let mut results = Vec::with_capacity(paths.len());
    let mut failed = 0usize;
    for src in paths {
        let r = batch_one(op, src, dest_dir, &dest_canon);
        if !r.ok {
            failed += 1;
            if crate::applog::should_log_sample(failed) {
                tracing::warn!(
                    op = op.label(),
                    src = %r.src,
                    dest = %r.dest,
                    error = r.error.as_deref().unwrap_or(""),
                    "finder_ops 逐项失败"
                );
            }
        }
        results.push(r);
    }
    let elapsed_ms = started.elapsed().as_millis();
    tracing::info!(
        op = op.label(),
        dest_dir = %dest_dir.display(),
        total = paths.len(),
        ok = paths.len() - failed,
        failed,
        elapsed_ms = elapsed_ms as u64,
        elapsed = %crate::applog::format_elapsed_ms(elapsed_ms),
        "finder_ops 批量完成"
    );
    results
}

/// 重命名实现(同步, 命令层负责 spawn_blocking)。返回新路径。
fn rename_blocking(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let started = Instant::now();
    let result = rename_inner(path, new_name);
    let elapsed_ms = started.elapsed().as_millis();
    match &result {
        Ok(dest) => tracing::info!(
            src = %path.display(),
            dest = %dest.display(),
            elapsed_ms = elapsed_ms as u64,
            elapsed = %crate::applog::format_elapsed_ms(elapsed_ms),
            "finder_ops 重命名完成"
        ),
        Err(e) => tracing::warn!(
            src = %path.display(),
            new_name,
            elapsed_ms = elapsed_ms as u64,
            error = %e,
            "finder_ops 重命名失败"
        ),
    }
    result
}

fn rename_inner(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let meta = path
        .symlink_metadata()
        .map_err(|_| "源文件不存在".to_string())?;
    let is_dir = meta.is_dir();
    let src_has_ext = !is_dir
        && path
            .extension()
            .map(|e| !e.is_empty())
            .unwrap_or(false);
    validate_new_name(new_name, src_has_ext)?;

    let parent = path.parent().ok_or("路径没有父目录")?;
    let old_name = path
        .file_name()
        .ok_or("路径没有文件名")?
        .to_string_lossy()
        .to_string();
    if old_name == new_name {
        return Ok(path.to_path_buf());
    }
    let dest = parent.join(new_name);

    // 目标已存在则报错不覆盖。唯一例外: 只改大小写时目标就是它自己
    // (大小写不敏感的文件系统上 dest 已"存在"), 允许改名。
    if path_taken(&dest) {
        let same_entry_case_only = !dest
            .symlink_metadata()
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(true)
            && old_name.to_lowercase() == new_name.to_lowercase()
            && dest.canonicalize().ok() == path.canonicalize().ok();
        if !same_entry_case_only {
            return Err("目标位置已有同名文件, 未覆盖".to_string());
        }
    }

    // 边车计划: 新 stem + 原边车扩展名大小写。全部预检, 冲突则整体不执行。
    let mut sidecars: Vec<(PathBuf, PathBuf)> = Vec::new();
    if !is_dir {
        let new_stem = Path::new(new_name)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        for sc_src in existing_sidecars(path) {
            let ext = sc_src
                .extension()
                .map(|e| e.to_string_lossy().to_string())
                .unwrap_or_else(|| "xmp".to_string());
            let sc_dest = parent.join(format!("{new_stem}.{ext}"));
            if sc_dest == sc_src {
                continue; // 只改了扩展名, 边车名字不变
            }
            if path_taken(&sc_dest) {
                let same_entry_case_only = !sc_dest
                    .symlink_metadata()
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(true)
                    && sc_src
                        .file_name()
                        .map(|n| n.to_string_lossy().to_lowercase())
                        == sc_dest
                            .file_name()
                            .map(|n| n.to_string_lossy().to_lowercase())
                    && sc_dest.canonicalize().ok() == sc_src.canonicalize().ok();
                if !same_entry_case_only {
                    return Err(format!(
                        "边车 {} 的新名字已被占用, 未重命名",
                        sc_src
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_default()
                    ));
                }
            }
            sidecars.push((sc_src, sc_dest));
        }
    }

    std::fs::rename(path, &dest).map_err(|e| format!("重命名失败: {e}"))?;

    // 边车随行; 中途失败回滚主文件与已改名的边车。
    let mut done: Vec<&(PathBuf, PathBuf)> = Vec::new();
    for pair in &sidecars {
        if let Err(e) = std::fs::rename(&pair.0, &pair.1) {
            let mut notes = Vec::new();
            for (sc_src, sc_dest) in done.iter().rev() {
                if std::fs::rename(sc_dest, sc_src).is_err() {
                    notes.push(format!("边车留在 {}", sc_dest.display()));
                }
            }
            if std::fs::rename(&dest, path).is_err() {
                notes.push(format!("主文件留在 {}", dest.display()));
            }
            let mut msg = format!("边车重命名失败: {e}");
            if !notes.is_empty() {
                msg.push_str(&format!("; 回滚未完全成功: {}", notes.join("、")));
            }
            return Err(msg);
        }
        done.push(pair);
    }

    Ok(dest)
}

// ── Tauri 命令 ──────────────────────────────────────────────────────────────
// 都是阻塞文件 IO: spawn_blocking 不占异步运行时线程(同 export_picks),
// applog::logged_timed 记命令耗时。参数名前端传 camelCase(path/newName/paths/destDir)。

/// 重命名一个文件(或文件夹), 同 stem 的 .xmp/.XMP 边车一并改名。返回新路径。
#[tauri::command]
pub async fn rename_file(path: String, new_name: String) -> Result<String, String> {
    crate::applog::logged_timed("rename_file", async move {
        tokio::task::spawn_blocking(move || {
            rename_blocking(Path::new(&path), &new_name)
                .map(|p| p.to_string_lossy().to_string())
        })
        .await
        .map_err(|e| format!("任务失败: {e}"))?
    })
    .await
}

/// 批量移动到目标文件夹(边车随行, 同名不覆盖)。逐项结果与请求顺序对应。
#[tauri::command]
pub async fn move_files(
    paths: Vec<String>,
    dest_dir: String,
) -> Result<Vec<FileOpResult>, String> {
    crate::applog::logged_timed("move_files", async move {
        tokio::task::spawn_blocking(move || {
            let paths: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
            batch_blocking(BatchOp::Move, &paths, Path::new(&dest_dir))
        })
        .await
        .map_err(|e| format!("任务失败: {e}"))
    })
    .await
}

/// 批量复制到目标文件夹(边车随行, 同名不覆盖, 复制后校验大小)。
#[tauri::command]
pub async fn copy_files(
    paths: Vec<String>,
    dest_dir: String,
) -> Result<Vec<FileOpResult>, String> {
    crate::applog::logged_timed("copy_files", async move {
        tokio::task::spawn_blocking(move || {
            let paths: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
            batch_blocking(BatchOp::Copy, &paths, Path::new(&dest_dir))
        })
        .await
        .map_err(|e| format!("任务失败: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    /// 真建出来的临时根(同 mover.rs 的夹具纪律: 先删再建 + 断言前提)。
    fn tmp(tag: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!(
            "iffinder_{}_{}_{}",
            tag,
            std::process::id(),
            n
        ));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(d.is_dir(), "夹具前提: 临时根必须真的建出来");
        d
    }

    fn write_file(p: &Path, bytes: &[u8]) {
        std::fs::write(p, bytes).unwrap();
        assert!(p.is_file(), "夹具前提: {} 必须真的存在", p.display());
    }

    fn mkdir(p: &Path) -> PathBuf {
        std::fs::create_dir_all(p).unwrap();
        assert!(p.is_dir(), "夹具前提: {} 必须是目录", p.display());
        p.to_path_buf()
    }

    #[test]
    fn rename_moves_file_and_returns_new_path() {
        let root = tmp("rename_basic");
        let src = root.join("IMG_1.jpg");
        write_file(&src, b"jpeg");
        let dest = rename_blocking(&src, "精修_1.jpg").unwrap();
        assert_eq!(dest, root.join("精修_1.jpg"));
        assert!(!src.exists());
        assert_eq!(std::fs::read(&dest).unwrap(), b"jpeg");
        // 扩展名可以改
        let dest2 = rename_blocking(&dest, "精修_1.jpeg").unwrap();
        assert!(dest2.is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_conflict_does_not_overwrite() {
        let root = tmp("rename_conflict");
        let src = root.join("a.jpg");
        let other = root.join("b.jpg");
        write_file(&src, b"aaa");
        write_file(&other, b"bbb");
        let err = rename_blocking(&src, "b.jpg").unwrap_err();
        assert!(err.contains("同名"), "应报同名冲突: {err}");
        assert_eq!(std::fs::read(&src).unwrap(), b"aaa");
        assert_eq!(std::fs::read(&other).unwrap(), b"bbb", "目标一个字节都不许动");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_rejects_illegal_names() {
        let root = tmp("rename_illegal");
        let src = root.join("a.jpg");
        write_file(&src, b"x");
        for bad in [
            "",
            "   ",
            "../evil.jpg",
            "..\\evil.jpg",
            "sub/evil.jpg",
            "sub\\evil.jpg",
            "..",
            ".",
            "a:b.jpg",
            "a*b.jpg",
            "a?b.jpg",
            "a\"b.jpg",
            "a<b.jpg",
            "a>b.jpg",
            "a|b.jpg",
            "CON.jpg",
            "con",
            "AUX.txt",
            "COM1.jpg",
            "lpt9.jpg",
            "noext",     // 扩展名不许去掉
            "trailing.", // 扩展名为空
            ".jpg",      // 主名为空
            " lead.jpg",
            "trail.jpg ",
        ] {
            assert!(
                rename_blocking(&src, bad).is_err(),
                "非法名必须被拒: {bad:?}"
            );
            assert!(src.is_file(), "拒绝后源文件必须原样保留: {bad:?}");
        }
        // 合法名不受影响: 多个点、中文、空格在中间、COM10 不是保留名
        assert!(rename_blocking(&src, "my photo.v2.jpg").is_ok());
        assert!(rename_blocking(&root.join("my photo.v2.jpg"), "COM10.jpg").is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_carries_sidecars_both_cases() {
        let root = tmp("rename_sidecar");
        let src = root.join("IMG_2.ARW");
        write_file(&src, b"raw");
        write_file(&root.join("IMG_2.xmp"), b"lower");
        // 大写 .XMP 在大小写不敏感的文件系统上与 .xmp 是同一个文件,
        // 只有两者能共存时才单独验它。
        let upper = root.join("IMG_2.XMP");
        std::fs::write(&upper, b"upper").unwrap();
        // 大小写不敏感时上面那笔写覆盖了 .xmp, 期望内容随之而变。
        let lower_content = std::fs::read(root.join("IMG_2.xmp")).unwrap();
        let upper_distinct = lower_content == b"lower";
        let dest = rename_blocking(&src, "IMG_2_精修.ARW").unwrap();
        assert!(dest.is_file());
        assert_eq!(
            std::fs::read(root.join("IMG_2_精修.xmp")).unwrap(),
            lower_content,
            "边车必须跟着改名"
        );
        assert!(!root.join("IMG_2.xmp").exists());
        if upper_distinct {
            assert_eq!(
                std::fs::read(root.join("IMG_2_精修.XMP")).unwrap(),
                b"upper",
                "大写 .XMP 边车也必须跟着改名且保留大小写"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_sidecar_conflict_blocks_everything() {
        let root = tmp("rename_sidecar_conflict");
        let src = root.join("a.jpg");
        write_file(&src, b"aaa");
        write_file(&root.join("a.xmp"), b"sidecar-a");
        write_file(&root.join("b.xmp"), b"sidecar-b");
        // b.jpg 不存在, 但边车目标 b.xmp 已被占用 → 整体不执行
        let err = rename_blocking(&src, "b.jpg").unwrap_err();
        assert!(err.contains("边车"), "应报边车冲突: {err}");
        assert!(src.is_file(), "主文件不许先动");
        assert!(!root.join("b.jpg").exists());
        assert_eq!(std::fs::read(&root.join("a.xmp")).unwrap(), b"sidecar-a");
        assert_eq!(std::fs::read(&root.join("b.xmp")).unwrap(), b"sidecar-b");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_missing_source_errors() {
        let root = tmp("rename_missing");
        assert!(rename_blocking(&root.join("nope.jpg"), "x.jpg").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_carries_sidecar_and_reports_per_item() {
        let root = tmp("move_basic");
        let src_dir = mkdir(&root.join("src"));
        let dest_dir = mkdir(&root.join("dest"));
        let src = src_dir.join("IMG_3.jpg");
        write_file(&src, b"jpeg3");
        write_file(&src_dir.join("IMG_3.xmp"), b"xmp3");
        let results = batch_blocking(BatchOp::Move, &[src.clone()], &dest_dir);
        assert_eq!(results.len(), 1);
        assert!(results[0].ok, "应成功: {:?}", results[0].error);
        assert_eq!(results[0].src, src.to_string_lossy());
        assert_eq!(
            results[0].dest,
            dest_dir.join("IMG_3.jpg").to_string_lossy()
        );
        assert!(!src.exists(), "移动后源不在原地");
        assert!(dest_dir.join("IMG_3.jpg").is_file());
        assert_eq!(std::fs::read(dest_dir.join("IMG_3.xmp")).unwrap(), b"xmp3");
        assert!(!src_dir.join("IMG_3.xmp").exists(), "边车随行");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_conflict_does_not_overwrite_and_skips_item() {
        let root = tmp("move_conflict");
        let src_dir = mkdir(&root.join("src"));
        let dest_dir = mkdir(&root.join("dest"));
        let a = src_dir.join("a.jpg");
        let b = src_dir.join("b.jpg");
        write_file(&a, b"new-a");
        write_file(&b, b"new-b");
        write_file(&dest_dir.join("a.jpg"), b"old-a");
        let results = batch_blocking(BatchOp::Move, &[a.clone(), b.clone()], &dest_dir);
        assert!(!results[0].ok, "冲突项必须失败");
        assert!(results[0].error.as_deref().unwrap().contains("同名"));
        assert!(results[1].ok, "不冲突的项照常移动: {:?}", results[1].error);
        assert_eq!(std::fs::read(dest_dir.join("a.jpg")).unwrap(), b"old-a");
        assert_eq!(std::fs::read(&a).unwrap(), b"new-a", "冲突项源保留");
        assert!(dest_dir.join("b.jpg").is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_sidecar_conflict_blocks_item() {
        let root = tmp("move_sidecar_conflict");
        let src_dir = mkdir(&root.join("src"));
        let dest_dir = mkdir(&root.join("dest"));
        let src = src_dir.join("a.jpg");
        write_file(&src, b"aaa");
        write_file(&src_dir.join("a.xmp"), b"src-xmp");
        write_file(&dest_dir.join("a.xmp"), b"dest-xmp");
        let results = batch_blocking(BatchOp::Move, &[src.clone()], &dest_dir);
        assert!(!results[0].ok);
        assert!(src.is_file(), "边车冲突时主文件也不动");
        assert!(!dest_dir.join("a.jpg").exists());
        assert_eq!(std::fs::read(dest_dir.join("a.xmp")).unwrap(), b"dest-xmp");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copy_keeps_source_carries_sidecar_and_verifies() {
        let root = tmp("copy_basic");
        let src_dir = mkdir(&root.join("src"));
        let dest_dir = mkdir(&root.join("dest"));
        let src = src_dir.join("IMG_4.jpg");
        write_file(&src, b"jpeg4-content");
        write_file(&src_dir.join("IMG_4.XMP"), b"xmp4");
        let results = batch_blocking(BatchOp::Copy, &[src.clone()], &dest_dir);
        assert!(results[0].ok, "应成功: {:?}", results[0].error);
        assert!(src.is_file(), "复制保留源");
        assert_eq!(
            std::fs::read(dest_dir.join("IMG_4.jpg")).unwrap(),
            b"jpeg4-content"
        );
        assert_eq!(std::fs::read(dest_dir.join("IMG_4.XMP")).unwrap(), b"xmp4");
        assert!(src_dir.join("IMG_4.XMP").is_file(), "边车源也保留");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copy_conflict_does_not_overwrite() {
        let root = tmp("copy_conflict");
        let src_dir = mkdir(&root.join("src"));
        let dest_dir = mkdir(&root.join("dest"));
        let src = src_dir.join("a.jpg");
        write_file(&src, b"new");
        write_file(&dest_dir.join("a.jpg"), b"old-longer-content");
        let results = batch_blocking(BatchOp::Copy, &[src], &dest_dir);
        assert!(!results[0].ok);
        assert_eq!(
            std::fs::read(dest_dir.join("a.jpg")).unwrap(),
            b"old-longer-content",
            "复制绝不截断覆盖已有文件"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn dest_dir_must_exist_and_be_a_directory() {
        let root = tmp("dest_invalid");
        let src = root.join("a.jpg");
        write_file(&src, b"x");
        let missing = root.join("nope");
        for op in [BatchOp::Move, BatchOp::Copy] {
            let results = batch_blocking(op, &[src.clone()], &missing);
            assert_eq!(results.len(), 1);
            assert!(!results[0].ok, "dest 不存在必须逐项报错");
            assert!(results[0].error.as_deref().unwrap().contains("不存在"));
            assert!(src.is_file(), "源不动");
        }
        // dest 是文件而不是目录
        let not_dir = root.join("file.txt");
        write_file(&not_dir, b"x");
        let results = batch_blocking(BatchOp::Move, &[src.clone()], &not_dir);
        assert!(!results[0].ok);
        assert!(results[0].error.as_deref().unwrap().contains("不是文件夹"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_into_own_parent_or_own_subtree_is_rejected() {
        let root = tmp("move_illegal_dest");
        let src = root.join("a.jpg");
        write_file(&src, b"x");
        // 已在目标文件夹中
        let results = batch_blocking(BatchOp::Move, &[src.clone()], &root);
        assert!(!results[0].ok);
        assert!(results[0].error.as_deref().unwrap().contains("已在目标"));
        assert!(src.is_file());

        // 文件夹移动到自己的子文件夹 / 自身
        let folder = mkdir(&root.join("folder"));
        write_file(&folder.join("inner.jpg"), b"y");
        let sub = mkdir(&folder.join("sub"));
        for dest in [&sub, &folder] {
            let results = batch_blocking(BatchOp::Move, &[folder.clone()], dest);
            assert!(!results[0].ok, "源是 dest 祖先/自身必须报错");
            assert!(folder.join("inner.jpg").is_file(), "源文件夹原样保留");
        }
        // 复制同理
        let results = batch_blocking(BatchOp::Copy, &[folder.clone()], &sub);
        assert!(!results[0].ok);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn move_and_copy_directory_recursively() {
        let root = tmp("dir_ops");
        let folder = mkdir(&root.join("shoot"));
        mkdir(&folder.join("raw"));
        write_file(&folder.join("a.jpg"), b"a");
        write_file(&folder.join("raw").join("b.arw"), b"bb");
        let dest_dir = mkdir(&root.join("dest"));

        let results = batch_blocking(BatchOp::Copy, &[folder.clone()], &dest_dir);
        assert!(results[0].ok, "复制目录应成功: {:?}", results[0].error);
        assert_eq!(
            std::fs::read(dest_dir.join("shoot").join("raw").join("b.arw")).unwrap(),
            b"bb"
        );
        assert!(folder.join("a.jpg").is_file(), "复制保留源目录");

        let dest2 = mkdir(&root.join("dest2"));
        let results = batch_blocking(BatchOp::Move, &[folder.clone()], &dest2);
        assert!(results[0].ok, "移动目录应成功: {:?}", results[0].error);
        assert!(!folder.exists(), "移动后源目录不在原地");
        assert!(dest2.join("shoot").join("a.jpg").is_file());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_volume_fallback_copies_verifies_then_removes_source() {
        // 真跨卷在单测环境里造不出来; 直接测退化路径的构件:
        // copy_file_no_overwrite 校验大小 + 目标已存在不覆盖。
        let root = tmp("fallback");
        let src = root.join("big.jpg");
        let data = vec![7u8; 100_000];
        write_file(&src, &data);
        let dest = root.join("copy.jpg");
        let n = copy_file_no_overwrite(&src, &dest).unwrap();
        assert_eq!(n, data.len() as u64);
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        // 目标已存在: create_new 拒绝, 内容不动
        assert!(copy_file_no_overwrite(&src, &dest).is_err());
        assert_eq!(std::fs::read(&dest).unwrap(), data);
        // move_entry 在同卷走 rename; 目标已存在时 rename 在 Unix 上会覆盖 ——
        // 所以覆盖防线在 batch_one 的预检, 这里只验正常移动。
        let moved = root.join("moved.jpg");
        move_entry(&src, &moved, false).unwrap();
        assert!(!src.exists());
        assert_eq!(std::fs::read(&moved).unwrap(), data);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missing_source_is_per_item_error() {
        let root = tmp("missing_src");
        let dest_dir = mkdir(&root.join("dest"));
        let ok_src = root.join("ok.jpg");
        write_file(&ok_src, b"ok");
        let results = batch_blocking(
            BatchOp::Copy,
            &[root.join("nope.jpg"), ok_src],
            &dest_dir,
        );
        assert!(!results[0].ok);
        assert!(results[1].ok, "一项失败不影响其它项");
        let _ = std::fs::remove_dir_all(&root);
    }
}
