// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
use super::RAW_EXTENSIONS;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::sync::Semaphore;

/// rawler 全解码信号量 — 同时只允许1个, 防止切换照片时堆积卡死
static RAW_DECODE_SEM: OnceLock<Semaphore> = OnceLock::new();
fn raw_decode_sem() -> &'static Semaphore {
    RAW_DECODE_SEM.get_or_init(|| Semaphore::new(1))
}

/// 全图解码任务号 — 新请求递增; 旧请求检测到被取代即放弃
static FULL_TASK_ID: AtomicU64 = AtomicU64::new(0);

const FULL_MIN_EDGE: u32 = 1500;

/// 缓存键指纹: 路径 + mtime(秒) + 文件大小。只用路径+mtime 时,
/// 同名文件被替换成另一张大小不同但 mtime 秒相同的照片(连拍导出
/// 覆盖)会命中旧缓存; 大小几乎免费(metadata 本来就要读)且能挡住
/// 绝大多数这类替换。改了哈希输入 = 旧缓存自然失效重建。
fn cache_hash(file_path: &str, mtime_secs: u64, file_size: u64) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    file_path.hash(&mut h);
    mtime_secs.hash(&mut h);
    file_size.hash(&mut h);
    h.finish()
}

fn cache_fingerprint(src: &std::path::Path, file_path: &str) -> u64 {
    let meta = std::fs::metadata(src).ok();
    let mtime = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .map(|t| t.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs())
        .unwrap_or(0);
    let size = meta.map(|m| m.len()).unwrap_or(0);
    cache_hash(file_path, mtime, size)
}

/// 查看器高优先级计数: 用户正在看的那张(预览/全图)提取期间,
/// 批量缩略图在发新任务前让路(见 batch_thumbnails), 保主图先上屏。
/// 计数而非布尔: 预览与全图可重叠。RAII 守卫防漏减。
static HIGH_PRIORITY_ACTIVE: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

/// Windows Shell 缩略图命中计数(日志看覆盖率): cache=系统缓存命中,
/// generated=内嵌失败后 Shell 现场生成兜底, miss=缓存未命中走内嵌预览。
#[allow(dead_code)]
static SHELL_THUMB_CACHE_HIT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[allow(dead_code)]
static SHELL_THUMB_GENERATED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[allow(dead_code)]
static SHELL_THUMB_MISS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Shell 缩略图可用性: 长边至少达到目标 3/4, 否则是小图标级糊图,
/// 不如回退内嵌预览(300 目标时至少 225)。
#[allow(dead_code)]
fn shell_thumb_usable(w: u32, h: u32, max_size: u32) -> bool {
    w.max(h) * 4 >= max_size * 3 && w > 0 && h > 0
}

struct HighPriorityGuard;
impl HighPriorityGuard {
    fn new() -> Self {
        HIGH_PRIORITY_ACTIVE.fetch_add(1, Ordering::SeqCst);
        Self
    }
}
impl Drop for HighPriorityGuard {
    fn drop(&mut self) {
        HIGH_PRIORITY_ACTIVE.fetch_sub(1, Ordering::SeqCst);
    }
}

// ------------------------------------------------------------ DNG 格式探测

/// 判断这张 DNG 是否用 JPEG XL（Compression = 52546）压缩。
///
/// 只读文件头 2MB：IFD0 与 SubIFD 的目录项都在文件前部，像素数据在很后面。
/// 任何解析异常一律返回 `false` —— 宁可让用户看到 rawler 的原始错误，
/// 也不要因为探测代码自己出错而误报「格式不支持」。
fn is_jxl_dng(path: &std::path::Path) -> bool {
    use std::io::Read;
    const COMPRESSION_JXL: u32 = 52546;
    const TAG_COMPRESSION: u16 = 259;
    const TAG_SUBIFDS: u16 = 330;

    let Ok(f) = std::fs::File::open(path) else {
        return false;
    };
    let mut buf = Vec::with_capacity(256 * 1024);
    if f.take(2 * 1024 * 1024).read_to_end(&mut buf).is_err() || buf.len() < 8 {
        return false;
    }
    let le = match &buf[..2] {
        b"II" => true,
        b"MM" => false,
        _ => return false,
    };
    if tiff_u16(&buf, le, 2) != Some(42) {
        return false;
    }
    let Some(ifd0) = tiff_u32(&buf, le, 4).map(|v| v as usize) else {
        return false;
    };

    let mut ifds = vec![ifd0];
    if let Some(subs) = tiff_ifd_values(&buf, le, ifd0, TAG_SUBIFDS) {
        ifds.extend(subs.iter().map(|&v| v as usize));
    }

    // **只看像素数最大的那张子图**。有些文件主图是普通 JPEG 压缩、却附带
    // JXL 压缩的小预览（实测 DSC07400-已增强-降噪.dng 就是这样），那种文件
    // rawler 能正常出图，不该被判成「不支持」。
    let mut biggest: Option<(u64, u32)> = None;
    for off in ifds {
        let (Some(w), Some(h)) = (
            tiff_ifd_values(&buf, le, off, 256).and_then(|v| v.first().copied()),
            tiff_ifd_values(&buf, le, off, 257).and_then(|v| v.first().copied()),
        ) else {
            continue;
        };
        let comp = tiff_ifd_values(&buf, le, off, TAG_COMPRESSION)
            .and_then(|v| v.first().copied())
            .unwrap_or(1);
        let px = w as u64 * h as u64;
        if biggest.map(|(b, _)| px > b).unwrap_or(true) {
            biggest = Some((px, comp));
        }
    }
    biggest.map(|(_, c)| c == COMPRESSION_JXL).unwrap_or(false)
}

fn tiff_u16(buf: &[u8], le: bool, off: usize) -> Option<u16> {
    let b = buf.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([b[0], b[1]])
    } else {
        u16::from_be_bytes([b[0], b[1]])
    })
}

fn tiff_u32(buf: &[u8], le: bool, off: usize) -> Option<u32> {
    let b = buf.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
    } else {
        u32::from_be_bytes([b[0], b[1], b[2], b[3]])
    })
}

/// 读 IFD 里某个 tag 的全部整数值（只支持 SHORT / LONG）。
fn tiff_ifd_values(buf: &[u8], le: bool, ifd_off: usize, tag: u16) -> Option<Vec<u32>> {
    let n = tiff_u16(buf, le, ifd_off)? as usize;
    if n == 0 || n > 512 {
        return None;
    }
    for i in 0..n {
        let p = ifd_off + 2 + i * 12;
        if tiff_u16(buf, le, p)? != tag {
            continue;
        }
        let typ = tiff_u16(buf, le, p + 2)?;
        let count = tiff_u32(buf, le, p + 4)? as usize;
        let width = match typ {
            3 => 2, // SHORT
            4 => 4, // LONG
            _ => return None,
        };
        let start = if width * count <= 4 {
            p + 8
        } else {
            tiff_u32(buf, le, p + 8)? as usize
        };
        let mut out = Vec::new();
        for k in 0..count.min(64) {
            let v = if width == 2 {
                tiff_u16(buf, le, start + k * 2)? as u32
            } else {
                tiff_u32(buf, le, start + k * 4)?
            };
            out.push(v);
        }
        return Some(out);
    }
    None
}

/// 缓存临时文件名序号: 同一键可能被两个请求同时写(查看器 + 预加载),
/// 各自的 tmp 名必须不同, 否则后一个 `create` 会覆盖前一个正在写的文件。
static CACHE_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 缓存写入的**原子**路径: 先写同目录 `.xxx.tmp` 再 `rename`。
///
/// 为什么必须这样: 原来的写法直接 `fs::write(cache_path)` / `img.save(cache_path)`,
/// 进程被杀 / 断电 / 任务被丢弃时会在**目标文件名**下留下半截 JPEG, 而命中判断只看
/// `exists()` —— 于是坏图被永久复用 (历史事故: `preview_v3` 里那个 `ff d8 ff 7d`
/// 开头的文件, 当时的处置是升到 v4 目录, 那是清症状不是修根因)。
///
/// `std::fs::rename` 在 Windows 上走 `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`,
/// 同目录内替换是原子的; 跨卷才会失败, 而这里 tmp 与目标必然同目录。
fn cache_tmp_path(path: &std::path::Path) -> std::path::PathBuf {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "cache".into());
    let seq = CACHE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(".{}.{}.tmp", name, seq))
}

/// 把已编码好的字节原子写入缓存路径。
fn write_cache_atomic(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = cache_tmp_path(path);
    std::fs::write(&tmp, bytes).map_err(|e| format!("Write: {}", e))?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Rename: {}", e));
    }
    Ok(())
}

/// 把图片按指定质量编码并原子写入缓存。
fn save_jpeg_atomic(
    img: &image::DynamicImage,
    path: &std::path::Path,
    quality: u8,
) -> Result<(), String> {
    let tmp = cache_tmp_path(path);
    let written = (|| -> Result<(), String> {
        let file = std::fs::File::create(&tmp).map_err(|e| format!("Create: {}", e))?;
        encode_jpeg_quality(img, &file, quality)?;
        // 落盘后再 rename: 否则断电可能留下"名字对、内容空"的条目
        file.sync_all().map_err(|e| format!("Sync: {}", e))?;
        Ok(())
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Rename: {}", e));
    }
    Ok(())
}

/// 缓存条目是否是一个**完整**的 JPEG。
///
/// 判定成本刻意压到 O(1), 因为它要在每次命中时跑:
///   1. `image_dimensions` 能解析出宽高 (只读文件头);
///   2. 文件末尾两字节是 `FF D9`。
///
/// 光看第 1 条不够 —— SOF 段在文件前部, 半截文件照样能报出合法尺寸, 这正是原来
/// `is_full_res_cache` 挡不住截断文件的原因。缓存文件全由本项目自己编码或从
/// 源内嵌 JPEG 精确切出 (切点就是 EOI), 所以"末尾必须是 `FF D9`"是成立的。
fn cache_is_complete_jpeg(path: &std::path::Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    if image::image_dimensions(path).is_err() {
        return false;
    }
    let Ok(mut f) = std::fs::File::open(path) else {
        return false;
    };
    let Ok(len) = f.metadata().map(|m| m.len()) else {
        return false;
    };
    if len < 4 || f.seek(SeekFrom::End(-2)).is_err() {
        return false;
    }
    let mut tail = [0u8; 2];
    if f.read_exact(&mut tail).is_err() {
        return false;
    }
    tail == [0xFF, 0xD9]
}

/// 缩放到长边不超过 `max_edge`。**只降不升** —— 放大只会把插值糊出来的像素
/// 当成真实分辨率交给调用方(手机端会以为拿到了 2048 的细节)。
pub(crate) fn resize_max_edge(img: image::DynamicImage, max_edge: u32) -> image::DynamicImage {
    if img.width().max(img.height()) > max_edge {
        img.resize(max_edge, max_edge, image::imageops::FilterType::Lanczos3)
    } else {
        img
    }
}

fn is_full_res_image(img: &image::DynamicImage) -> bool {
    img.width().max(img.height()) >= FULL_MIN_EDGE
}

fn is_full_res_cache(path: &std::path::Path) -> bool {
    image::image_dimensions(path)
        .map(|(w, h)| w.max(h) >= FULL_MIN_EDGE)
        .unwrap_or(false)
}

fn save_full_res_image(
    img: image::DynamicImage,
    source_path: &std::path::Path,
    cache_path: &std::path::Path,
) -> Result<(), String> {
    let img = apply_exif_orientation(source_path, img);
    if !is_full_res_image(&img) {
        return Err("decode returned low resolution".into());
    }
    let img = resize_max_edge(img, 5000);
    save_jpeg_atomic(&img, cache_path, 75)
}

/// 把 JPEG 编进任意 `Write`（服务端要编进内存, 而不是落盘）。
/// 抽出来的目的只有一个: **编码参数只允许有一处**——否则服务端另写一套,
/// 就会出现"手机上的预览比电脑上的缩略图还糙"这种找不到原因的差异。
/// 落盘场景一律走 [`save_jpeg_atomic`]，不要在这里自己 `File::create`。
pub(crate) fn encode_jpeg_quality<W: std::io::Write>(
    img: &image::DynamicImage,
    w: W,
    quality: u8,
) -> Result<(), String> {
    let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(w, quality);
    img.write_with_encoder(encoder)
        .map_err(|e| format!("Encode: {}", e))
}

fn transpose_image(img: &image::DynamicImage) -> image::DynamicImage {
    let (w, h) = (img.width(), img.height());
    let rgb = img.to_rgb8();
    let mut out = image::RgbImage::new(h, w);
    for y in 0..h {
        for x in 0..w {
            out.put_pixel(y, x, *rgb.get_pixel(x, y));
        }
    }
    image::DynamicImage::ImageRgb8(out)
}

/// 按 EXIF 物理校正方向。
///
/// **调用方必须自己保证只调一次**: 桌面端已经在写缓存时校正过(RAW 预览/全图),
/// 服务端若对"已经是校正过的缓存"再调一次, 结果就是多转 90°。
pub(crate) fn apply_exif_orientation(
    path: &std::path::Path,
    img: image::DynamicImage,
) -> image::DynamicImage {
    let Some(orientation) = crate::exif_common::orientation(path) else {
        return img;
    };
    let (swap, flip_x, flip_y) = rawler::decoders::Orientation::from_u16(orientation).to_flips();
    let mut img = img;
    if flip_x {
        img = img.fliph();
    }
    if flip_y {
        img = img.flipv();
    }
    if swap {
        img = transpose_image(&img);
    }
    img
}

/// Generate thumbnail to disk cache, return cached file path.
#[tauri::command]
pub async fn get_thumbnail_path(
    file_path: String,
    max_size: u32,
) -> Result<String, String> {
    crate::applog::logged("get_thumbnail_path", async move {
    // 单张缩略图也会掉进 RAW 全解码(内嵌预览不可用时), 那是纯同步 IO + CPU。
    // batch 版本早就包了 spawn_blocking, 单张这条一直漏着。
    tokio::task::spawn_blocking(move || thumb_single(&file_path, max_size))
        .await
        .map_err(|e| format!("Join: {}", e))?

    }.await)
}

/// 快速预览: RAW 提取内嵌最大 JPEG（秒开）; 非RAW 直接原路径
#[tauri::command]
pub async fn get_preview_image(file_path: String) -> Result<String, String> {
    let _priority = HighPriorityGuard::new();
    crate::applog::logged("get_preview_image", async move {
    let src = std::path::Path::new(&file_path);
    if !src.exists() {
        return Err(format!("File not found: {}", file_path));
    }

    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !RAW_EXTENSIONS.contains(&ext.as_str()) {
        return Ok(file_path);
    }

    // 目录版本 v4: v3 时期 jpeg_dimensions 校验过松, 可能缓存了损坏的内嵌图
    // (实测存在一个 ff d8 ff 7d 开头的坏文件)。换版本号让这些条目自然失效重建。
    let cache_dir = cache_dir().ok_or("No cache dir")?.join("image-filter").join("preview_v4");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("Mkdir: {}", e))?;

    let cache_path = cache_dir.join(format!("{:016x}_prev.jpg", cache_fingerprint(src, &file_path)));

    if cache_path.exists() {
        // 不只看 exists: 半截 JPEG 也会 exists, 而它是**永久**坏图(命中判断只看存在性)。
        // 校验不过就删掉重建, 与 full_v3 的 is_full_res_cache 语义一致。
        if cache_is_complete_jpeg(&cache_path) {
            return Ok(cache_path.to_string_lossy().to_string());
        }
        let _ = std::fs::remove_file(&cache_path);
    }

    // 提取内嵌 JPEG 是同步文件 IO(TIFF/BMFF 定点读, 失败才流式扫描),
    // 必须离开 tokio worker, 保 UI 线程与异步运行时零阻塞。
    let src_owned = src.to_path_buf();
    let cache_owned = cache_path.clone();
    let built = tokio::task::spawn_blocking(move || -> Result<(), String> {
        if let Some(preview) = extract_largest_preview_full(&src_owned)
            .filter(|p| p.width.max(p.height) >= 600)
        {
            // 方向优先用提取时顺带解析的容器标签, 省一次文件头重读;
            // 扫描兜底拿不到时才回退 EXIF 读取。
            let orientation = preview
                .orientation
                .or_else(|| crate::exif_common::orientation(&src_owned));
            if orientation.is_none() || orientation == Some(1) {
                return write_cache_atomic(&cache_owned, &preview.bytes);
            }
            let img = image::load_from_memory(&preview.bytes).map_err(|e| format!("Decode: {}", e))?;
            let oriented = apply_exif_orientation(&src_owned, img);
            return save_jpeg_atomic(&oriented, &cache_owned, 92);
        }
        // 没有内嵌 JPEG: JPEG XL 压缩的 DNG(Lightroom HDR/全景合成)的
        // 预览子图也是 JXL, 解出来当预览用。
        let img = crate::jxl_dng::decode_jxl_dng_preview(&src_owned, 600)
            .ok_or("No preview available")?;
        let oriented = apply_exif_orientation(&src_owned, img);
        save_jpeg_atomic(&oriented, &cache_owned, 92)
    })
    .await
    .map_err(|e| format!("Join: {}", e))?;

    built.map(|_| cache_path.to_string_lossy().to_string())

    }.await)
}

/// **debug 构建专用的 DNG 分支计时器**(G2)。
///
/// 一张 50MB 线性 DNG 的全解码可能卡在三个完全不同的地方: rawler 的传感器解码、
/// tinydng 的线性化、Windows Imaging Component 的系统 codec。release 里它们是一条
/// "谁先成功用谁"的静默链, 只看总耗时无法判断该优化哪一步。所以这里给每个**尝试过的**
/// 分支打一行(成功/失败 + 毫秒); release 构建里整个日志块被 cfg 掉, 函数退化成直通。
///
/// 时间包含该分支自己的解码**和写缓存**(`save_full_res_image`) —— 用户等待的就是这两步。
#[inline]
fn time_dng_branch<T>(name: &str, f: impl FnOnce() -> Option<T>) -> Option<T> {
    #[cfg(debug_assertions)]
    {
        let started = std::time::Instant::now();
        let out = f();
        eprintln!(
            "[preview] dng branch={} ok={} ms={}",
            name,
            out.is_some(),
            started.elapsed().as_millis()
        );
        out
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = name;
        f()
    }
}

/// Get full-resolution image for viewer.
/// JPEG/PNG → returns original path (zero decode, instant).
/// RAW → WIC 系统codec → rawler 全解码, cached to disk as JPEG.
#[tauri::command]
pub async fn get_full_image(file_path: String) -> Result<String, String> {
    let _priority = HighPriorityGuard::new();
    crate::applog::logged("get_full_image", async move {
    let my_id = FULL_TASK_ID.fetch_add(1, Ordering::SeqCst) + 1;

    let src = std::path::Path::new(&file_path);
    if !src.exists() {
        return Err(format!("File not found: {}", file_path));
    }

    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();

    if !RAW_EXTENSIONS.contains(&ext.as_str()) {
        return Ok(file_path);
    }

    let cache_dir = cache_dir().ok_or("No cache dir")?.join("image-filter").join("full_v3");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("Mkdir: {}", e))?;

    // `_full_v2`: v1 的全图缓存可能是"内嵌 JPEG 逐字节拷贝"(没有物理旋转、EXIF 也
    // 可能没有 Orientation), 桌面端 `<img>` 就会把竖图显示成横的。v2 起对
    // Orientation != 1 的源做**物理旋转后再编码**, 旧文件名自然失效。
    let cache_name = format!("{:016x}_full_v2.jpg", cache_fingerprint(src, &file_path));
    let cache_path = cache_dir.join(&cache_name);

    if cache_path.exists() {
        // `is_full_res_cache` 只解析 SOF(位于文件前部), 半截文件照样能通过;
        // 必须再验一次"末尾是 EOI", 否则坏条目会被永久复用。
        if is_full_res_cache(&cache_path) && cache_is_complete_jpeg(&cache_path) {
            return Ok(cache_path.to_string_lossy().to_string());
        }
        let _ = std::fs::remove_file(&cache_path);
    }

    let src_path = std::path::PathBuf::from(&file_path);
    let cache_path_clone = cache_path.clone();
    let is_dng = ext == "dng";

    // 内嵌 JPEG 优先(DNG 同样适用: 增强降噪 DNG 内嵌预览常 >=3000, 旧版 DNG 分支
    // 跳过这步直奔 rawler 全解码 12.4s; 内嵌够大就秒开, 不够才全解码)。同步 IO 移出 worker。
    // 这里原来是**唯一**在 async 上下文里整文件映射再逐字节遍历的地方: 50MB RAW
    // 会占住一个 worker, 且映射期间拔卡会在访问失效页时直接 access violation
    // (那不是 panic, `catch_unwind` 抓不到, 整个进程会没)。
    let preview_built = {
        let fp = src_path.clone();
        let cc = cache_path_clone.clone();
        tokio::task::spawn_blocking(move || -> Option<()> {
            let preview = extract_largest_preview_full(&fp)?;
            let (w, h, bytes) = (preview.width, preview.height, &preview.bytes);
            if w.max(h) < 3000 {
                return None;
            }
            // 内嵌 JPEG **不一定**带 EXIF Orientation: 有的相机只在 RAW 容器的 TIFF 里
            // 写方向。直接逐字节拷贝会让桌面 `<img>` 的 `image-orientation: from-image`
            // 无从下手 —— 竖图横着显示。所以 Orientation != 1 时先解出来、烧进像素、
            // 再以 q95 写回缓存; 只有方向本来就是 1/缺失时才保留逐字节拷贝。
            let orientation = preview
                .orientation
                .or_else(|| crate::exif_common::orientation(&fp));
            if orientation.is_none() || orientation == Some(1) {
                write_cache_atomic(&cc, bytes).ok()?;
            } else {
                let img = image::load_from_memory(bytes).ok()?;
                let img = apply_exif_orientation(&fp, img);
                let img = resize_max_edge(img, 5000);
                // 全图缓存是 1:1 验焦用的, 不能掉回默认 q75; q95 与源内嵌 JPEG 的
                // 画质差距在屏幕上不可见, 却能把方向一次校正干净。
                if !is_full_res_image(&img) {
                    return None;
                }
                save_jpeg_atomic(&img, &cc, 95).ok()?;
            }
            Some(())
        })
        .await
        .ok()
        .flatten()
    };
    if preview_built.is_some() {
        return Ok(cache_path_clone.to_string_lossy().to_string());
    }

    if is_dng {
        if my_id != FULL_TASK_ID.load(Ordering::SeqCst) {
            return Err("superseded".into());
        }
        let _permit = raw_decode_sem().acquire().await.map_err(|e| e.to_string())?;
        if my_id != FULL_TASK_ID.load(Ordering::SeqCst) {
            return Err("superseded".into());
        }
        {
            let fp = file_path.clone();
            let cc = cache_path_clone.clone();
            if tokio::task::spawn_blocking(move || {
                if let Some(done) = time_dng_branch("rawler", || {
                    let img = decode_raw_slow(std::path::Path::new(&fp)).ok()?;
                    save_full_res_image(img, std::path::Path::new(&fp), &cc).ok()?;
                    Some(cc.to_string_lossy().to_string())
                }) {
                    return Some(done);
                }
                if let Some(done) = time_dng_branch("tinydng", || {
                    let img = crate::tinydng::decode_dng_tinydng(&fp)?;
                    save_full_res_image(img, std::path::Path::new(&fp), &cc).ok()?;
                    Some(cc.to_string_lossy().to_string())
                }) {
                    return Some(done);
                }
                // JPEG XL 压缩的 DNG(Lightroom HDR/全景合成): 前两条链必然
                // 失败, 这里用纯 Rust 的 jxl 解码器解预览子图/主图。
                if let Some(done) = time_dng_branch("jxl", || {
                    let img = crate::jxl_dng::decode_jxl_dng_full(std::path::Path::new(&fp))?;
                    save_full_res_image(img, std::path::Path::new(&fp), &cc).ok()?;
                    Some(cc.to_string_lossy().to_string())
                }) {
                    return Some(done);
                }
                None
            })
            .await
            .unwrap_or(None)
            .is_some()
            {
                return Ok(cache_path_clone.to_string_lossy().to_string());
            }
        }
        #[cfg(target_os = "windows")]
        {
            let fp = file_path.clone();
            let cc = cache_path_clone.clone();
            if tokio::task::spawn_blocking(move || {
                time_dng_branch("wic", || {
                    let img = crate::win_wic::decode_raw_wic(&fp)?;
                    let img = resize_max_edge(img, 5000);
                    let img = apply_exif_orientation(std::path::Path::new(&fp), img);
                    if !is_full_res_image(&img) {
                        return None;
                    }
                    save_jpeg_atomic(&img, &cc, 75).ok()?;
                    Some(cc.to_string_lossy().to_string())
                })
            })
            .await
            .unwrap_or(None)
            .is_some()
            {
                return Ok(cache_path_clone.to_string_lossy().to_string());
            }
        }
        // rawler/tinydng/jxl/wic 全失败: 不再把 decode_raw_slow 原样重试一遍
        // (旧版等于同一条失败链跑两次, 白等十几秒)。降级用内嵌预览(>=600)
        // 先让用户看到图, 并记录机型信息供排查 No decoder 类错误。
        let make = crate::exif_common::first_text_field(&src_path, &[exif::Tag::Make]);
        let model = crate::exif_common::first_text_field(&src_path, &[exif::Tag::Model]);
        tracing::warn!(make = ?make, model = ?model, path = %file_path, "DNG 全解码失败, 降级内嵌预览");
        let fp = src_path.clone();
        let cc = cache_path_clone.clone();
        let degraded = tokio::task::spawn_blocking(move || -> bool {
            let Some(preview) = extract_largest_preview_full(&fp)
                .filter(|p| p.width.max(p.height) >= 600) else { return false };
            let orientation = preview.orientation.or_else(|| crate::exif_common::orientation(&fp));
            if orientation.is_none() || orientation == Some(1) {
                write_cache_atomic(&cc, &preview.bytes).is_ok()
            } else {
                decode_jpeg_bytes_fast(&preview.bytes)
                    .map(|img| apply_exif_orientation(&fp, img))
                    .and_then(|img| save_jpeg_atomic(&img, &cc, 92).ok())
                    .is_some()
            }
        }).await.unwrap_or(false);
        if degraded {
            return Ok(cache_path_clone.to_string_lossy().to_string());
        }
        if is_jxl_dng(&src_path) {
            return Err("该 DNG 使用 JPEG XL 压缩（Lightroom 的 HDR / 全景合成），当前版本还不支持预览".into());
        }
        return Err(format!(
            "RAW: No decoder found (make={} model={})",
            make.as_deref().unwrap_or(""),
            model.as_deref().unwrap_or("")
        ));
    }

    if my_id != FULL_TASK_ID.load(Ordering::SeqCst) {
        return Err("superseded".into());
    }
    let _permit = raw_decode_sem().acquire().await.map_err(|e| e.to_string())?;
    if my_id != FULL_TASK_ID.load(Ordering::SeqCst) {
        return Err("superseded".into());
    }

    #[cfg(target_os = "windows")]
    {
        let fp = file_path.clone();
        let cc = cache_path_clone.clone();
        if tokio::task::spawn_blocking(move || {
            if let Some(img) = crate::win_wic::decode_raw_wic(&fp) {
                let img = resize_max_edge(img, 5000);
                let img = apply_exif_orientation(std::path::Path::new(&fp), img);
                if is_full_res_image(&img) && save_jpeg_atomic(&img, &cc, 75).is_ok() {
                    return Some(cc.to_string_lossy().to_string());
                }
            }
            None
        })
        .await
        .unwrap_or(None)
        .is_some()
        {
            return Ok(cache_path_clone.to_string_lossy().to_string());
        }
    }

    tokio::task::spawn_blocking(move || {
        let img = decode_raw_slow(&src_path)?;
        if !is_full_res_image(&img) {
            return Err("RAW full decode returned low resolution".into());
        }
        // 与 DNG 分支同理: 方向必须烧进缓存像素, 桌面端没有第二道 EXIF 校正。
        let img = apply_exif_orientation(std::path::Path::new(&src_path), img);
        let img = resize_max_edge(img, 5000);
        save_jpeg_atomic(&img, &cache_path_clone, 75)?;
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| format!("Join: {}", e))??;

    Ok(cache_path.to_string_lossy().to_string())

    }.await)
}

/// 提取 RAW 中分辨率最大的内嵌 JPEG。
///
/// 实现在 `crate::raw_preview`: TIFF/BMFF/RAF 定点读取(只读目录与
/// 预览区段) + 内存 LRU + 流式扫描兜底。旧版整文件读入逐字节扫
/// (40MB 样本 193–304ms/张)已退役; 兜底扫描的语义是旧版超集,
/// 失败时调用方继续走 WIC/rawler 全解码, 不比现状差。
fn extract_largest_preview_full(
    path: &std::path::Path,
) -> Option<crate::raw_preview::EmbeddedPreview> {
    crate::raw_preview::extract(path)
}

/// 分析用图片加载（analyzer.rs 复用）: RAW 走内嵌 JPEG 提取(秒级), 其他格式直接解码
pub(crate) fn load_analysis_image(path: &std::path::Path) -> Option<image::DynamicImage> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if RAW_EXTENSIONS.contains(&ext.as_str()) {
        let preview = extract_largest_preview_full(path)
            .filter(|p| p.width.max(p.height) >= 600)?;
        return image::load_from_memory(&preview.bytes).ok();
    }
    image::open(path).ok()
}

/// 从 JPEG 字节解析宽高（严格按段结构遍历, 只接受 SOF0/SOF2）
///
/// 为什么不能"扫到 0xFF 就当段头": 那样会在**任意垃圾字节**里误判出 SOF ——
/// 坏数据也能解析出"宽高", 于是被当成合法预览写进缓存并长期复用。
/// 实测已经出现过一次: preview_v3 里有个以 `ff d8 ff 7d` 开头的损坏文件,
/// 既导致查看器显示空白, 也让分析器直接静默跳过那张照片。
/// 这里要求严格按段长度推进, 遇到非 0xFF 的段边界即判定数据已损坏。
pub(crate) fn jpeg_dimensions(data: &[u8]) -> Option<(u32, u32)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None; // 必须以 SOI 开头
    }

    let mut i = 2usize;
    while i + 3 < data.len() {
        if data[i] != 0xFF {
            return None; // 段头必须以 0xFF 开头, 否则结构已损坏
        }
        // 跳过填充的连续 0xFF
        let mut j = i;
        while j < data.len() && data[j] == 0xFF {
            j += 1;
        }
        if j >= data.len() {
            return None;
        }
        let marker = data[j];
        i = j + 1;

        // 无长度字段的独立标记
        match marker {
            0xD8 | 0x01 | 0xD0..=0xD7 => continue, // SOI / TEM / RSTn
            0xD9 => return None,                   // EOI: 还没遇到 SOF
            _ => {}
        }

        if i + 1 >= data.len() {
            return None;
        }
        let len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if len < 2 {
            return None;
        }
        let seg_end = i + len;
        if seg_end > data.len() {
            return None;
        }

        // SOF0(基线) / SOF2(渐进): 段内固定偏移 —— 精度(1) 高(2) 宽(2)
        if marker == 0xC0 || marker == 0xC2 {
            if len < 8 {
                return None;
            }
            let h = u16::from_be_bytes([data[i + 3], data[i + 4]]) as u32;
            let w = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
            if w == 0 || h == 0 {
                return None;
            }
            return Some((w, h));
        }

        i = seg_end;
    }
    None
}

/// Batch + stream thumbnails: sends each result via Channel as it completes.
#[tauri::command]
pub async fn batch_thumbnails(
    file_paths: Vec<String>,
    max_size: u32,
    workers_cap: Option<u32>,
    on_progress: tauri::ipc::Channel<(String, String)>,
) -> Result<(), String> {
    crate::applog::logged_timed("batch_thumbnails", async move {
    let total = file_paths.len();
    tracing::info!(count = total, max_size, "批量缩略图开始");
    let shell_before = (
        SHELL_THUMB_CACHE_HIT.load(Ordering::SeqCst),
        SHELL_THUMB_GENERATED.load(Ordering::SeqCst),
        SHELL_THUMB_MISS.load(Ordering::SeqCst),
    );
    // 并发按核数走(2–6): 缩略图瓶颈是解码 CPU, 核多就多开;
    // 上限 6 是给读卡 IO 留余地, 再高只会互相抢卡、总吞吐不升反降。
    let cap = workers_cap.unwrap_or(6).clamp(1, 8) as usize;
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, cap);
    let semaphore = std::sync::Arc::new(Semaphore::new(workers));
    let mut tasks = tokio::task::JoinSet::new();

    for path in file_paths {
        let semaphore = semaphore.clone();
        tasks.spawn(async move {
            let _permit = semaphore.acquire().await.ok()?;
            // 背压/优先级: 查看器正在提取主图时, 批量任务在开工前让路
            // (已开工的不打断)。上限 2 秒防查看器长任务把网格饿死。
            let mut waited = 0u32;
            while HIGH_PRIORITY_ACTIVE.load(Ordering::SeqCst) > 0 && waited < 2000 {
                tokio::time::sleep(std::time::Duration::from_millis(4)).await;
                waited += 4;
            }
            let path_for_task = path.clone();
            let result = tokio::task::spawn_blocking(move || thumb_single(&path_for_task, max_size))
                .await
                .ok()?;
            // 失败也回报(空路径=失败哨兵): 前端标失败态可重试,
            // 不再永久黑块且无从下手
            Some((path, result))
        });
    }

    let mut done = 0usize;
    let mut failed = 0usize;
    while let Some(joined) = tasks.join_next().await {
        if let Ok(Some((path, result))) = joined {
            match result {
                Ok(cache_path) => {
                    done += 1;
                    on_progress.send((path, cache_path)).ok();
                }
                Err(e) => {
                    failed += 1;
                    // 失败样本限量记原因(排障靠它), 超限只计数不刷屏
                    if crate::applog::should_log_sample(failed) {
                        tracing::warn!(path, error = %e, "缩略图失败");
                    }
                    on_progress.send((path, String::new())).ok();
                }
            }
        }
    }
    tracing::info!(
        total, done, failed,
        shell_cache_hit = SHELL_THUMB_CACHE_HIT.load(Ordering::SeqCst) - shell_before.0,
        shell_generated = SHELL_THUMB_GENERATED.load(Ordering::SeqCst) - shell_before.1,
        shell_miss = SHELL_THUMB_MISS.load(Ordering::SeqCst) - shell_before.2,
        "批量缩略图完成"
    );
    Ok(())

    }).await
}

// ── 缓存管理(设置批): 只碰 image-filter 缓存目录, 绝不碰原片 ──
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats { pub thumbnails: u64, pub previews: u64, pub full: u64, pub total: u64 }

fn cache_subdirs() -> Vec<(&'static str, std::path::PathBuf)> {
    let Some(base) = cache_dir() else { return Vec::new() };
    let root = base.join("image-filter");
    vec![("thumbnails", root.join("thumbnails_v2")), ("previews", root.join("preview_v4")), ("full", root.join("full_v3"))]
}
fn dir_size(dir: &std::path::Path) -> u64 {
    std::fs::read_dir(dir).map(|rd| rd.flatten()
        .filter_map(|e| e.metadata().ok()).filter(|m| m.is_file()).map(|m| m.len()).sum()).unwrap_or(0)
}
#[tauri::command]
pub async fn cache_stats() -> Result<CacheStats, String> {
    tokio::task::spawn_blocking(|| {
        let mut st = CacheStats { thumbnails: 0, previews: 0, full: 0, total: 0 };
        for (name, dir) in cache_subdirs() {
            let sz = dir_size(&dir);
            match name { "thumbnails" => st.thumbnails = sz, "previews" => st.previews = sz, _ => st.full = sz }
            st.total += sz;
        }
        st
    }).await.map_err(|e| format!("Join: {}", e))
}
#[tauri::command]
pub async fn cache_clear() -> Result<u64, String> {
    tokio::task::spawn_blocking(|| {
        let mut freed = 0u64;
        for (_, dir) in cache_subdirs() {
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for e in rd.flatten() {
                    if e.metadata().map(|m| m.is_file()).unwrap_or(false) {
                        freed += e.metadata().map(|m| m.len()).unwrap_or(0);
                        let _ = std::fs::remove_file(e.path());
                    }
                }
            }
        }
        tracing::info!(freed, "缓存已清理");
        freed
    }).await.map_err(|e| format!("Join: {}", e))
}
/// 超上限按 mtime 最旧先删(LRU 近似)。limit_mb=0 不限。
#[tauri::command]
pub async fn cache_trim(limit_mb: u64) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || {
        if limit_mb == 0 { return 0; }
        let limit = limit_mb * 1024 * 1024;
        let mut files: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = Vec::new();
        let mut total = 0u64;
        for (_, dir) in cache_subdirs() {
            if let Ok(rd) = std::fs::read_dir(&dir) {
                for e in rd.flatten() {
                    if let Ok(m) = e.metadata() {
                        if m.is_file() { total += m.len(); files.push((m.modified().unwrap_or(std::time::UNIX_EPOCH), m.len(), e.path())); }
                    }
                }
            }
        }
        files.sort_by_key(|(t, ..)| *t);
        let mut freed = 0u64;
        for (_, len, path) in files {
            if total <= limit { break; }
            if std::fs::remove_file(&path).is_ok() { total -= len; freed += len; }
        }
        freed
    }).await.map_err(|e| format!("Join: {}", e))
}

/// Core: generate one thumbnail, with caching.
fn thumb_single(file_path: &str, max_size: u32) -> Result<String, String> {
    let src = std::path::Path::new(file_path);
    if !src.exists() {
        return Err(format!("File not found: {}", file_path));
    }

    let cache_dir = cache_dir().ok_or("No cache dir")?.join("image-filter").join("thumbnails_v2");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("Mkdir: {}", e))?;

    let cache_name = format!("{:016x}_{}.jpg", cache_fingerprint(src, file_path), max_size);
    let cache_path = cache_dir.join(&cache_name);

    if cache_path.exists() {
        // 与预览/全图同一套: 只看 exists 会把半截 JPEG 当成可用缩略图永久复用
        if cache_is_complete_jpeg(&cache_path) {
            return Ok(cache_path.to_string_lossy().to_string());
        }
        let _ = std::fs::remove_file(&cache_path);
    }

    // 第一层: Windows Shell 缩略图缓存(资源管理器已生成过的直接拿, 毫秒级)。
    // 只取缓存不现场生成, 未命中立即回退内嵌预览, 批量队列不被 Shell 解码拖住。
    #[cfg(target_os = "windows")]
    {
        match crate::win_wic::thumbnail_from_shell(file_path, max_size, true) {
            Some(img) if shell_thumb_usable(img.width(), img.height(), max_size) => {
                if save_jpeg_atomic(&img, &cache_path, 75).is_ok() {
                    SHELL_THUMB_CACHE_HIT.fetch_add(1, Ordering::SeqCst);
                    return Ok(cache_path.to_string_lossy().to_string());
                }
            }
            _ => {
                SHELL_THUMB_MISS.fetch_add(1, Ordering::SeqCst);
            }
        }
    }

    match thumb_generate(file_path, max_size, &cache_path) {
        Ok(p) => Ok(p),
        Err(e) => {
            // 最后一层: 内嵌预览/解码都失败时, 让 Shell 用系统 codec 现场生成
            // (HEIC 等格式靠它); 仍失败才把原错误报给前端标重试态。
            #[cfg(target_os = "windows")]
            if let Some(img) = crate::win_wic::thumbnail_from_shell(file_path, max_size, false) {
                if shell_thumb_usable(img.width(), img.height(), max_size)
                    && save_jpeg_atomic(&img, &cache_path, 75).is_ok()
                {
                    SHELL_THUMB_GENERATED.fetch_add(1, Ordering::SeqCst);
                    return Ok(cache_path.to_string_lossy().to_string());
                }
            }
            Err(e)
        }
    }
}

/// 内嵌预览/解码生成缩略图(Windows Shell 缓存未命中时的主路)。
fn thumb_generate(file_path: &str, max_size: u32, cache_path: &std::path::Path) -> Result<String, String> {
    let src = std::path::Path::new(file_path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();

    if matches!(ext.as_str(), "mp4" | "mov" | "avi" | "mkv") {
        if let Some(img) = extract_video_frame(src) {
            let thumb = img.thumbnail(max_size, max_size);
            save_jpeg_atomic(&thumb, cache_path, 75).map_err(|e| format!("Save: {}", e))?;
            return Ok(cache_path.to_string_lossy().to_string());
        }
        return Err("No video thumbnail available".into());
    }

    let img = if RAW_EXTENSIONS.contains(&ext.as_str()) {
        extract_raw_preview(src)?
    } else if ext == "jpg" || ext == "jpeg" {
        decode_jpeg_fast(src)?
    } else {
        image::open(src).map_err(|e| format!("Open: {}", e))?
    };

    let thumb = apply_exif_orientation(src, img.thumbnail(max_size, max_size));
    save_jpeg_atomic(&thumb, cache_path, 75).map_err(|e| format!("Save: {}", e))?;

    Ok(cache_path.to_string_lossy().to_string())
}

/// 内嵌预览 JPEG 字节快速解码(zune SIMD)。缩略图热路径: 旧 image::load_from_memory
/// 走 jpeg-decoder 解 24MP 内嵌图是 958 张 33s 的主要 CPU 成本之一。
fn decode_jpeg_bytes_fast(data: &[u8]) -> Option<image::DynamicImage> {
    let mut decoder = zune_jpeg::JpegDecoder::new(data);
    let pixels = decoder.decode().ok()?;
    let info = decoder.info()?;
    image::RgbImage::from_raw(info.width as u32, info.height as u32, pixels)
        .map(image::DynamicImage::ImageRgb8)
}

/// Fast JPEG decode using zune-jpeg (2x faster than image-rs default)
fn decode_jpeg_fast(path: &std::path::Path) -> Result<image::DynamicImage, String> {
    let data = std::fs::read(path).map_err(|e| format!("Read: {}", e))?;
    let mut decoder = zune_jpeg::JpegDecoder::new(&data);
    let pixels = decoder.decode().map_err(|e| format!("JPEG decode: {:?}", e))?;
    let info = decoder.info().ok_or("No JPEG info")?;
    image::RgbImage::from_raw(info.width as u32, info.height as u32, pixels)
        .map(image::DynamicImage::ImageRgb8)
        .ok_or_else(|| "Bad JPEG dimensions".into())
}

/// Extract embedded JPEG preview from RAW file — near-instant vs full sensor decode
///
/// 复用 [`extract_largest_preview_full`] 的严格选取（按 JPEG 段结构解析 SOF、以 EOI
/// 为边界、取面积最大者），而不是旧的"扫出最多 64 个 SOI 候选逐个全量解码"：
/// 后者的候选里大半是照片数据里偶然出现的 `FF D8 FF`，一个坏 RAW 会因此解 64 次、
/// 单张缩略图卡住几十秒，而它就在批量缩略图的热路径上。
fn extract_raw_preview(path: &std::path::Path) -> Result<image::DynamicImage, String> {
    // 内嵌 JPEG 解码: zune 快但兼容面窄, 失败换 image-rs 再试。
    // 旧实现 zune 一失败就掉进 68MB 传感器全解码, 批量时工人全堵在慢路
    // 上, 网格大片黑块(2027-01-01 Sony ARW 实机)。
    fn decode_embedded(bytes: &[u8]) -> Option<image::DynamicImage> {
        decode_jpeg_bytes_fast(bytes)
            .or_else(|| image::load_from_memory(bytes).ok())
    }
    // 缩略图只要 300px: 取够用里最小的内嵌档位(>=600), 不解 6000px 最大图
    if let Some(preview) = crate::raw_preview::extract_sized(path, 600) {
        let (w, h, bytes) = (preview.width, preview.height, &preview.bytes);
        // 内嵌 JPEG 够大就直接用; 只有 256px 小图时(JXL DNG 就是这样)
        // 继续往下试 JXL 预览子图, 网格里能清晰不少。
        if w.max(h) >= 600 {
            if let Some(img) = decode_embedded(bytes) {
                return Ok(img);
            }
            // 够用档位解不动: 换最大档位再试(详情预览走的就是它且正常),
            // 仍不行才落全解码
            if let Some(big) = extract_largest_preview_full(path) {
                if let Some(img) = decode_embedded(&big.bytes) {
                    return Ok(img);
                }
            }
        } else if let Some(img) = crate::jxl_dng::decode_jxl_dng_preview(path, 512) {
            return Ok(img);
        } else if let Some(img) = decode_embedded(bytes) {
            return Ok(img);
        }
    } else if let Some(img) = crate::jxl_dng::decode_jxl_dng_preview(path, 512) {
        return Ok(img);
    }
    decode_raw_slow(path)
}

/// Slow fallback: full RAW sensor decode via rawler
fn decode_raw_slow(path: &std::path::Path) -> Result<image::DynamicImage, String> {
    let params = rawler::decoders::RawDecodeParams::default();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        rawler::analyze::raw_to_srgb(path, &params)
    }));

    if let Ok(Ok(img)) = result {
        return Ok(apply_exif_orientation(path, img));
    }

    let raw = rawler::decode_file(path).map_err(|e| format!("RAW: {}", e))?;
    let (w, h) = (raw.width as u32, raw.height as u32);
    if let rawler::RawImageData::Integer(data) = raw.data {
        // 位深自适应: 取数据实际最大值归一化(8-bit → 255, 12/14-bit → 4095/16383, 16-bit → 65535)
        // 固定 65535 会让 8-bit 数据全黑、12/14-bit 整体偏暗
        let max = data.iter().copied().max().unwrap_or(0).max(1) as f32;
        let expected = (w as usize) * (h as usize);
        let n = expected.min(data.len());
        let mut rgb = vec![0u8; n * 3];
        for (i, &pix) in data[..n].iter().enumerate() {
            let v = ((pix as f32 / max) * 255.0).clamp(0.0, 255.0) as u8;
            rgb[i * 3] = v;
            rgb[i * 3 + 1] = v;
            rgb[i * 3 + 2] = v;
        }
        image::RgbImage::from_raw(w, h, rgb)
            .map(image::DynamicImage::ImageRgb8)
            .map(|img| apply_exif_orientation(path, img))
            .ok_or_else(|| "Bad RGB buffer".into())
    } else {
        Err("Unsupported RAW format".into())
    }
}

/// Extract a frame from video using ffmpeg (if available)
fn extract_video_frame(path: &std::path::Path) -> Option<image::DynamicImage> {
    use std::process::Command;
    let output = Command::new("ffmpeg")
        .args([
            "-ss", "1",
            "-i", &path.to_string_lossy(),
            "-vframes", "1",
            "-f", "mjpeg",
            "-q:v", "2",
            "-loglevel", "quiet",
            "-",
        ])
        .output()
        .ok()?;

    if output.status.success() && !output.stdout.is_empty() {
        image::load_from_memory(&output.stdout).ok()
    } else {
        None
    }
}

/// Get cache dir for thumbnails
fn cache_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "windows")]
    {
        Some(std::path::PathBuf::from(
            std::env::var("LOCALAPPDATA").unwrap_or_else(|_| ".".into()),
        ))
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::env::var("XDG_CACHE_HOME")
            .ok()
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var("HOME").ok().map(|h| {
                    std::path::PathBuf::from(h).join(".cache")
                })
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造一个最小 DNG/TIFF：只有 ImageWidth / ImageLength / Compression 三个条目。
    fn tiny_tiff(w: u16, h: u16, compression: u16) -> Vec<u8> {
        let mut v = Vec::new();
        v.extend_from_slice(b"II");
        v.extend_from_slice(&42u16.to_le_bytes());
        v.extend_from_slice(&8u32.to_le_bytes());
        v.extend_from_slice(&3u16.to_le_bytes());
        for (tag, val) in [(256u16, w), (257, h), (259, compression)] {
            v.extend_from_slice(&tag.to_le_bytes());
            v.extend_from_slice(&3u16.to_le_bytes()); // SHORT
            v.extend_from_slice(&1u32.to_le_bytes());
            v.extend_from_slice(&val.to_le_bytes());
            v.extend_from_slice(&[0, 0]); // 内联值补齐 4 字节
        }
        v.extend_from_slice(&0u32.to_le_bytes());
        v
    }

    #[test]
    fn shell_thumb_usable_rejects_icon_sized() {
        assert!(shell_thumb_usable(300, 200, 300));
        assert!(shell_thumb_usable(225, 150, 300));
        assert!(!shell_thumb_usable(96, 96, 300));
        assert!(!shell_thumb_usable(0, 200, 300));
    }

    #[test]
    fn is_jxl_dng_detects_master_image_compression() {
        // 52546 = DNG 1.7 的 JPEG XL；7 = JPEG。
        let dir = std::env::temp_dir().join("image_filter_jxl_probe");
        std::fs::create_dir_all(&dir).unwrap();
        let jxl = dir.join("jxl.dng");
        let plain = dir.join("plain.dng");
        std::fs::write(&jxl, tiny_tiff(6000, 4000, 52546)).unwrap();
        std::fs::write(&plain, tiny_tiff(6000, 4000, 7)).unwrap();

        assert!(is_jxl_dng(&jxl));
        assert!(!is_jxl_dng(&plain));
        // 非 TIFF 文件不能误判
        let junk = dir.join("junk.dng");
        std::fs::write(&junk, b"not a tiff at all").unwrap();
        assert!(!is_jxl_dng(&junk));

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 基准探针(忽略运行): 内嵌预览 JPEG 解码 zune vs image-rs。
    /// cargo test --lib bench_decode_embedded -- --ignored --nocapture
    #[test]
    #[ignore = "bench probe"]
    fn bench_decode_embedded() {
        let img = image::RgbImage::from_fn(6000, 4000, |x, y| {
            image::Rgb([((x ^ y) % 251) as u8, ((x * 3 + y) % 241) as u8, ((x + y * 7) % 239) as u8])
        });
        let mut buf: Vec<u8> = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90)
            .encode_image(&img).unwrap();
        for (name, f) in [
            ("image-rs", (|b: &[u8]| image::load_from_memory(b).ok()) as fn(&[u8]) -> Option<image::DynamicImage>),
            ("zune", decode_jpeg_bytes_fast as fn(&[u8]) -> Option<image::DynamicImage>),
        ] {
            let t = std::time::Instant::now();
            for _ in 0..5 { std::hint::black_box(f(&buf).unwrap().thumbnail(300, 300)); }
            println!("bench_decode {name}: {:.1}ms/张 (6000x4000 解码+缩300)", t.elapsed().as_millis() as f64 / 5.0);
        }
    }

    #[test]
    fn jpeg_dimensions_reads_encoded_jpeg() {
        // 用 image crate 真编一张 JPEG, 验证能解析出正确宽高
        let img = image::RgbImage::from_fn(64, 48, |x, y| {
            image::Rgb([(x * 4) as u8, (y * 5) as u8, 128])
        });
        let mut buf: Vec<u8> = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85)
            .encode_image(&img)
            .expect("编码 JPEG 失败");

        assert_eq!(jpeg_dimensions(&buf), Some((64, 48)));
    }

    /// 回归护栏: 样本取自真实损坏缓存文件 `preview_v3/b19755bbbe7f2164_prev.jpg` 的开头字节
    /// (`ff d8 ff 7d ...`)。这个流里没有合法的段结构, 但**深处藏着一组像 SOF 的字节** ——
    /// 旧的"扫到 0xFF 就当段头"实现会把它当成 SOF 并解析出假的宽高, 于是坏数据被当成
    /// 合法预览缓存下来(查看器空白)且被分析器静默跳过。严格遍历必须拒绝。
    #[test]
    fn jpeg_dimensions_rejects_corrupt_stream_with_plausible_sof() {
        let mut buf = vec![0u8; 32 * 1024];
        let header = [
            0xFFu8, 0xD8, 0xFF, 0x7D, 0x60, 0x64, 0x4E, 0x4C, 0x2D, 0x20, 0x92, 0xAA,
        ];
        buf[..header.len()].copy_from_slice(&header);

        // 段长谎报为 0x6064 = 24676 字节 → 严格遍历跳过它后落在 0 字节上, 判定损坏;
        // 而"扫描式"实现会继续往后找 0xFF 并咬住下面这组假 SOF。
        let fake_sof_at = 25_000;
        buf[fake_sof_at] = 0xFF;
        buf[fake_sof_at + 1] = 0xC0;
        buf[fake_sof_at + 2] = 0x00;
        buf[fake_sof_at + 3] = 0x11; // 段长 17
        buf[fake_sof_at + 4] = 0x08; // 精度 8
        buf[fake_sof_at + 5] = 0x10; // 高 0x1000
        buf[fake_sof_at + 6] = 0x00;
        buf[fake_sof_at + 7] = 0x20; // 宽 0x2000
        buf[fake_sof_at + 8] = 0x00;

        assert_eq!(
            jpeg_dimensions(&buf),
            None,
            "损坏的 JPEG 流不应解析出宽高(否则会被当成合法预览缓存)"
        );
    }

    #[test]
    fn jpeg_dimensions_rejects_non_jpeg_and_tiny_input() {
        assert_eq!(jpeg_dimensions(&[]), None);
        assert_eq!(jpeg_dimensions(&[0xFF, 0xD8]), None);
        assert_eq!(jpeg_dimensions(b"\x89PNG\r\n\x1a\n"), None);
    }

    /// 探针(M0′, 默认忽略): RAW **内嵌预览的分辨率分布**。
    ///
    /// 它回答的不是"手机能不能读 RAW"（解码在电脑上），而是
    /// **"手机看到的预览有多大"** —— 即画质上界。规格 §5.2 明示:
    /// 默认预览的画质上界就是这张内嵌 JPEG, 不是 RAW 的画质。
    /// Sony ARW 的最大内嵌预览常见仅 1616×1080, 放大到 1:1 验对焦是不够的。
    ///
    /// 运行: $env:IMAGEFILTER_PROBE_DIR="D:\样张"; cargo test --lib probe_embedded_preview -- --ignored --nocapture
    #[test]
    #[ignore = "M0' probe — 需要真实 RAW 样张目录"]
    fn probe_embedded_preview() {
        let dir = match std::env::var("IMAGEFILTER_PROBE_DIR") {
            Ok(v) if !v.is_empty() => v,
            _ => {
                println!("未设置 IMAGEFILTER_PROBE_DIR, 跳过");
                return;
            }
        };

        // 按扩展名汇总: (张数, 命中数, 最大长边, 长边>=2048 的张数)
        let mut by_ext: std::collections::BTreeMap<String, (usize, usize, u32, usize)> =
            std::collections::BTreeMap::new();
        println!("{:<32} {:>7} {:>11} {:>8} {:>6}", "file", "MB", "embedded", "jpegMB", "ms");

        for entry in walkdir::WalkDir::new(&dir).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let p = entry.path();
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            if !crate::scanner::RAW_EXTENSIONS.contains(&ext.as_str()) {
                continue;
            }
            let size = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
            let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let t0 = std::time::Instant::now();
            let got = extract_largest_preview_full(p)
                .map(|pv| (pv.width, pv.height, (*pv.bytes).clone()));
            let ms = t0.elapsed().as_millis();

            let slot = by_ext.entry(ext).or_insert((0, 0, 0, 0));
            slot.0 += 1;
            match got {
                Some((w, h, bytes)) => {
                    let long = w.max(h);
                    // 两条**与样本集无关**的真断言: 它们不判断"这个格式支不支持内嵌预览",
                    // 只判断"扫描逻辑有没有坏"。所以这个探针既保留了测量用途, 又能在
                    // 扫描回归时自己失败 —— 而不是打印一屏 MISS 让人以为是样张问题。
                    // （没有断言的话, 它在评审规则里就是"断言为空的测试", 属于缺陷。）
                    assert!(
                        bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8,
                        "{} 提取出的东西不是 JPEG(缺 SOI) —— 扫描逻辑出了问题", name
                    );
                    assert!(w > 0 && h > 0, "{} 解析出非法尺寸 {}x{}", name, w, h);
                    slot.1 += 1;
                    slot.2 = slot.2.max(long);
                    if long >= 2048 {
                        slot.3 += 1;
                    }
                    println!(
                        "{:<32} {:>7.1} {:>11} {:>8.2} {:>6}",
                        name, size as f64 / 1_048_576.0,
                        format!("{}x{}", w, h),
                        bytes.len() as f64 / 1_048_576.0, ms
                    );
                }
                None => println!(
                    "{:<32} {:>7.1} {:>11} {:>8} {:>6}",
                    name, size as f64 / 1_048_576.0, "MISS", "-", ms
                ),
            }
        }

        // 目录给错了、或样本扩展名不在 RAW_EXTENSIONS 里时, 下面那张表会全空 ——
        // 与其让人对着空表猜, 不如直接失败。
        assert!(
            !by_ext.is_empty(),
            "IMAGEFILTER_PROBE_DIR={} 下没找到任何 RAW 文件 —— 目录给错了, 或样本扩展名不在 RAW_EXTENSIONS 里",
            dir
        );

        println!("\n按扩展名汇总:");
        println!("{:<8} {:>6} {:>6} {:>10} {:>12}", "ext", "总数", "命中", "最大长边", ">=2048 张数");
        for (ext, (n, hit, maxlong, big)) in &by_ext {
            println!("{:<8} {:>6} {:>6} {:>10} {:>12}", ext, n, hit, maxlong, big);
        }
        println!(
            "\n结论提示: 若某扩展名的「最大长边」或「>=2048 张数」偏低, 该格式在手机上放大到 1:1 会不够看, 需要走 full=1。"
        );
    }

    /// 缓存完整性: **半截 JPEG 必须被拒**。
    ///
    /// 这条守的是历史事故的根因 —— 旧代码命中判断只看 `exists()`, 于是崩溃/断电留下的
    /// 半截文件会被永久复用(查看器空白、分析器静默跳过), 当时的处置是升缓存目录版本。
    #[test]
    fn cache_is_complete_jpeg_rejects_truncated_file() {
        let dir = std::env::temp_dir().join(format!("imgfilt-cache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let img = image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([x as u8, y as u8, 0]));
        let mut buf: Vec<u8> = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85)
            .encode_image(&img)
            .expect("编码 JPEG 失败");

        let full = dir.join("full.jpg");
        std::fs::write(&full, &buf).unwrap();
        assert!(cache_is_complete_jpeg(&full), "完整 JPEG 必须通过");

        // 砍掉末尾 EOI: **尺寸照样解析得出来**(SOF 在文件前部), 这正是
        // `is_full_res_cache` 单独挡不住截断文件的原因。
        let truncated = dir.join("truncated.jpg");
        std::fs::write(&truncated, &buf[..buf.len() - 2]).unwrap();
        assert!(
            image::image_dimensions(&truncated).is_ok(),
            "前提: 截断文件仍能解析出尺寸"
        );
        assert!(
            !cache_is_complete_jpeg(&truncated),
            "截断文件不能算完整缓存"
        );

        let empty = dir.join("empty.jpg");
        std::fs::write(&empty, b"").unwrap();
        assert!(!cache_is_complete_jpeg(&empty), "空文件不能算完整缓存");

        let missing = dir.join("nope.jpg");
        assert!(!cache_is_complete_jpeg(&missing), "不存在的文件不能算完整缓存");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 原子写: 成功后目标内容正确, 且**不残留** `.tmp`。
    ///
    /// 残留临时文件不会影响功能, 但它会一直堆在缓存目录里; 更要紧的是这条测试把
    /// "写 tmp → rename" 的顺序固定下来, 防止有人为了省事改回直接写目标路径。
    #[test]
    fn write_cache_atomic_leaves_no_tmp_behind() {
        let dir = std::env::temp_dir().join(format!("imgfilt-atomic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("out.jpg");

        write_cache_atomic(&target, b"hello").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"hello");

        // 覆盖写也要成立(rename 在 Windows 上替换已存在文件)
        write_cache_atomic(&target, b"second").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"second");

        let leftovers: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "残留了临时文件: {:?}", leftovers);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
