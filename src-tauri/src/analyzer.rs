// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
use rayon::prelude::*;
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

static ABORT: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisResult {
    pub path: String,
    pub blur_score: f64,
    pub is_blurry: bool,
    pub is_overexposed: bool,
    pub is_underexposed: bool,
    /// 无组时字段缺席(前端以 undefined 判断); 若序列化成 null,
    /// 前端 `!== undefined` 会把每张分析过的照片都标成"重复"(实机回归)。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_group: Option<u32>,
    pub is_best_in_group: bool,
}

/// 清晰度评估前先把图像归一化到这个长边。
///
/// 为什么必须归一化: 这个得分随像素规模漂移。同一张图实测(长边 → 拉普拉斯方差)
/// 512→139.5 / 768→175.9 / 1024→203.4 / 1536→534.1, 相差近 4 倍。
/// 而 `load_analysis_image` 对 JPEG 返回**原图**(可达 6000px)、对 RAW 返回**内嵌预览**
/// (各机型不同, 常见 1616px), 不归一化就没有一个阈值能同时适配两种情况。
const BLUR_ANALYSIS_EDGE: u32 = 1024;

/// 分块网格边长: 8 → 8x8 = 64 块(1024 长边时每块约 128x128 像素)
const SHARPNESS_BLOCK_GRID: u32 = 8;

/// 清晰度阈值(归一化到 1024 长边、再取 8x8 分块最大块方差后标定): 低于该值判为模糊。
///
/// 标定数据 —— 29 张真实照片(取自应用自身的预览/全图缓存) 与其高斯 sigma=6 软化版:
///   真实照片:          最小 122.4 / p10 188.4 / 中位数 407.6
///   软化后:            中位数 3.4 / p90 42.8 / 最大 57.6
/// 阈值 75 落在两簇之间(距最软的软图 1.30x, 距最糊的真图 1.63x): 该样本上
/// 真实照片误报 0/28, 软化图命中 28/28。
///
/// 为什么用"分块最大值"而不是全图方差: 全图方差会被大面积平滑背景拉低,
/// **大光圈虚化背景的人像会被误判成模糊** —— 而这类照片的主体其实是清晰的。
/// 取最大块方差等价于问"画面里有没有任何一块是清晰的", 这才符合初筛意图。
/// 实测分离度: 全图方差 1.08x(几乎无法分离) → 分块最大 2.12x。
/// 代价: 主体极小、只有一小块清晰区域时可能漏报(初筛场景可接受)。
/// 想更抗单块噪声可改为"前 4 块均值"(实测分离度 1.36x, 略低)。
const BLUR_THRESHOLD: f64 = 75.0;

/// 近重复判定的 Hamming 距离阈值(位): 两张图的感知哈希距离 ≤ 该值才归为同组。
///
/// 指标: `image_hasher` 的 `DoubleGradient` + `hash_size(16, 16)` = **256 位**,
/// 距离是纯 Hamming 位数(无条件、可解释), 取代了原先 imgfprint 的"条件均值 score"
/// —— 后者会把 Hamming 距离 >32/64 的块排除、不计入分母, 于是大面积平坦区
/// (天空/虚化背景)会把不同照片也推成高相似度。
///
/// 参考值: Czkawka 源码 `SIMILAR_VALUES` 的 hash 16 行是 `[2, 5, 15, 30, 40, 40]`
/// (六档相似度预设, 越小越严); 其 GUI 说明 hash 32/64 "几乎不会有误报"。
/// 本项目取偏严的一档: 初筛时**误标比漏标更烦人**(用户实测反馈"重复标记太多"),
/// 所以只把几乎同一张的连拍归组。
///
/// 实测标定(应用自身缓存的 28 张真实照片, 378 个两两组合):
///   同源(同一张照片的 preview vs full, 含分辨率/压缩差异): 距离 2/4/6/9/10/14/24
///   不同源: 最小 4/4/5/5/7/8/9..., 而真正不同的场景**全部 > 46 位**(断层明显)
///   阈值扫描 —— dist<=2: 误判 0/371; <=5: 4/371(1.1%); <=10: 11/371; <=30: 15/371
/// 注意"不同源"里距离 4~16 的那些其实是**同一场景的连拍**, 感知上确实几乎一样:
/// 本阈值只归并最接近的一小撮, 想更宽松(把同场景连拍也归组)可调到 8~10。
const DUPLICATE_MAX_DISTANCE: u32 = 5;

/// 拉普拉斯响应方差(纯计算, 便于单测直接喂合成像素): 值越大越锐, 平坦画面为 0。
///
/// 注意 `gray` 必须是**连续缓冲、行距等于 w**; 分块时由 [`block_sharpness`] 先拷成连续块。
///
/// 修复记录: 此前实现先求 `mean = 平均|拉普拉斯响应|`, 再求**灰度值相对该 mean 的方差**,
/// 即 `E[(gray - mean|L|)²]` —— 那衡量的是全局亮度离散度, 与对焦无关:
/// 实测同一张图原图得分 56569、高斯模糊 15px 后 57533(几乎不变), 连纯灰图都有 16384,
/// 而判定阈值是 100, 导致"模糊"标记在真实使用中永不出现。
fn laplacian_variance(gray: &[u8], w: u32, h: u32) -> f64 {
    let w = w as usize;
    let h = h as usize;
    // 过小图像没有完整的 3x3 邻域, 直接返回 0(不可判定), 避免 1..h-1 下溢/除零
    if w < 3 || h < 3 {
        return 0.0;
    }

    let mut sum = 0.0;
    let mut sum_sq = 0.0;
    let mut count = 0u64;

    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let idx = y * w + x;
            // 拉普拉斯响应 L = 4*中心 - 上下左右
            let lap = 4.0 * gray[idx] as f64
                - gray[idx - w] as f64
                - gray[idx + w] as f64
                - gray[idx - 1] as f64
                - gray[idx + 1] as f64;
            sum += lap;
            sum_sq += lap * lap;
            count += 1;
        }
    }

    if count == 0 {
        return 0.0;
    }
    let n = count as f64;
    let mean = sum / n;
    // Var(L) = E[L²] - E[L]²; 浮点误差可能给出极小负数, 夹到 0
    (sum_sq / n - mean * mean).max(0.0)
}

/// 分块清晰度: 切成 [`SHARPNESS_BLOCK_GRID`]² 块, 每块算拉普拉斯方差, 取**最大值**。
/// 图像过小时(< 3 * 网格)退化为整图方差。
fn block_sharpness(gray: &[u8], w: u32, h: u32) -> f64 {
    let grid = SHARPNESS_BLOCK_GRID;
    if w < 3 * grid || h < 3 * grid {
        return laplacian_variance(gray, w, h);
    }

    let stride = w as usize;
    let mut best = 0.0f64;
    let mut block: Vec<u8> = Vec::new();

    for by in 0..grid {
        let y0 = (by * h / grid) as usize;
        let y1 = ((by + 1) * h / grid) as usize;
        let bh = y1 - y0;
        for bx in 0..grid {
            let x0 = (bx * w / grid) as usize;
            let x1 = ((bx + 1) * w / grid) as usize;
            let bw = x1 - x0;
            if bw < 3 || bh < 3 {
                continue;
            }
            // 拷成连续块(约 16KB)再复用整图实现, 避免为带 stride 的切片再写一套卷积
            block.clear();
            for row in y0..y1 {
                let start = row * stride + x0;
                block.extend_from_slice(&gray[start..start + bw]);
            }
            let v = laplacian_variance(&block, bw as u32, bh as u32);
            if v > best {
                best = v;
            }
        }
    }
    best
}

/// 一张照片的分析结果(清晰度 + 曝光)
struct Metrics {
    sharpness: f64,
    overexposed: bool,
    underexposed: bool,
}

/// 解码后的图只做**一次**归一化 + **一次**灰度转换, 由清晰度与曝光共用。
///
/// 之前曝光是在**全尺寸**图上另做一次 `to_luma8()`: 对 24MP 原图等于多遍历 2400 万像素、
/// 多分配 24MB, 这是 AI 分析时 CPU 占用偏高的一处来源。
fn metrics_of(img: &image::DynamicImage) -> Metrics {
    // 用双线性(Triangle)而非 Lanczos: Lanczos 的振铃会凭空抬高高频能量, 让"锐度"虚高
    let normalized;
    let img = if img.width().max(img.height()) > BLUR_ANALYSIS_EDGE {
        normalized = img.resize(
            BLUR_ANALYSIS_EDGE,
            BLUR_ANALYSIS_EDGE,
            image::imageops::FilterType::Triangle,
        );
        &normalized
    } else {
        img
    };
    let gray = img.to_luma8();
    let (overexposed, underexposed) = exposure_check_luma(&gray);
    Metrics {
        sharpness: block_sharpness(gray.as_raw(), gray.width(), gray.height()),
        overexposed,
        underexposed,
    }
}

/// 仅取清晰度(单测/标定用)
#[cfg(test)]
fn sharpness_of(img: &image::DynamicImage) -> f64 {
    metrics_of(img).sharpness
}

/// 曝光判定的纯计算部分(analyzer 内部与单测共用)
fn exposure_check_luma(gray: &image::GrayImage) -> (bool, bool) {
    let (w, h) = gray.dimensions();
    let total = (w * h) as f64; // 尺寸为 0 时 total=0, 下面的比值会是 NaN → 两个判定都 false
    if total == 0.0 {
        return (false, false);
    }

    let mut highlights = 0u64;
    let mut shadows = 0u64;

    for pixel in gray.iter() {
        if *pixel > 250 {
            highlights += 1;
        }
        if *pixel < 5 {
            shadows += 1;
        }
    }

    let over = (highlights as f64 / total) > 0.15;
    let under = (shadows as f64 / total) > 0.30;
    (over, under)
}

/// Analyze single photo: blur + exposure
/// RAW 文件走内嵌 JPEG 提取（image::open 不支持 RAW, 直接解码会静默失败）
fn analyze_single(path: &Path) -> Option<(f64, bool, bool, bool)> {
    let img = crate::scanner::images::load_analysis_image(path)?;
    let m = metrics_of(&img);
    Some((
        m.sharpness,
        m.sharpness < BLUR_THRESHOLD,
        m.overexposed,
        m.underexposed,
    ))
}

/// Stop ongoing analysis
#[tauri::command]
pub fn stop_analysis() {
    tracing::info!("用户停止分析");
    ABORT.store(true, Ordering::SeqCst);
}

/// Batch analyze photos — 串行 + 可中止（每项检查 ABORT 标志）;
/// 解码与统计都是重 CPU / 阻塞 I/O, 整体放进 blocking 线程池, 不占 tokio worker
/// (否则分析期间会占住一个异步 worker, 影响 IPC 响应)。
#[tauri::command]
pub async fn analyze_photos(
    file_paths: Vec<String>,
    on_progress: tauri::ipc::Channel<AnalysisResult>,
) -> Result<(), String> {
    crate::applog::logged_timed("analyze_photos", async move {
    ABORT.store(false, Ordering::SeqCst);
    tracing::info!(count = file_paths.len(), "AI 分析开始");
    let started = std::time::Instant::now();

    let (ok_count, fail_count, aborted) = tokio::task::spawn_blocking(move || {
        let (mut ok_count, mut fail_count, mut aborted) = (0usize, 0usize, false);
        for path_str in &file_paths {
            if ABORT.load(Ordering::Relaxed) { aborted = true; break; }
            let path = Path::new(path_str);
            let result = if let Some((score, blurry, over, under)) = analyze_single(path) {
                ok_count += 1;
                AnalysisResult {
                    path: path_str.clone(), blur_score: score,
                    is_blurry: blurry, is_overexposed: over, is_underexposed: under,
                    duplicate_group: None, is_best_in_group: false,
                }
            } else {
                fail_count += 1;
                // 逐文件样本限量: 全批解码失败时不刷屏, 总数看完成汇总的 failed。
                if crate::applog::should_log_sample(fail_count) {
                    tracing::warn!(path = %path_str, "分析解码失败");
                }
                AnalysisResult {
                    path: path_str.clone(), blur_score: 0.0,
                    is_blurry: false, is_overexposed: false, is_underexposed: false,
                    duplicate_group: None, is_best_in_group: false,
                }
            };
            on_progress.send(result).ok();
        }
        (ok_count, fail_count, aborted)
    })
    .await
    .map_err(|e| format!("分析任务失败: {}", e))?;

    tracing::info!(
        ok = ok_count, failed = fail_count, aborted,
        elapsed_ms = started.elapsed().as_millis() as u64,
        "AI 分析完成"
    );
    Ok(())

    }).await
}

/// Find duplicate/burst groups via perceptual hash
#[tauri::command]
pub async fn find_duplicates(
    file_paths: Vec<String>,
) -> Result<Vec<AnalysisResult>, String> {
    crate::applog::logged_timed("find_duplicates", async move {
    tracing::info!(count = file_paths.len(), "重复检测开始");
    let started = std::time::Instant::now();
    if file_paths.len() < 2 {
        return Ok(vec![]);
    }

    // 限制并发: 之前裸 par_iter 会占满所有逻辑核(本机 16 线程), 笔记本上风扇起飞、整机卡顿。
    // 这里上限 4 个线程, 给 UI 与系统留出余量; 再往上收益会先撞上磁盘带宽。
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(2, 4);
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .build()
        .map_err(|e| format!("线程池创建失败: {}", e))?;

    // 一张图只解码一次: 同一个 DynamicImage 既算感知哈希, 也算清晰度/曝光
    // (旧实现先用 imgfprint 解一次字节、再 load_analysis_image 解一次, 白跑一遍全量解码)
    struct Entry {
        /// 在 file_paths 中的原始下标。解码失败的照片会被 filter_map 丢掉,
        /// 若直接用 entries 下标回填 results, 失败点之后所有重复标记都会错位到别的照片上。
        orig_index: usize,
        hash: image_hasher::ImageHash,
        sharpness: f64,
        overexposed: bool,
        underexposed: bool,
    }

    let hasher = image_hasher::HasherConfig::new()
        .hash_alg(image_hasher::HashAlg::DoubleGradient)
        .hash_size(16, 16)
        .to_hasher();

    let entries: Vec<Entry> = pool.install(|| {
        file_paths
            .par_iter()
            .enumerate()
            .filter_map(|(orig_index, path_str)| {
                let path = Path::new(path_str);
                // RAW 走内嵌 JPEG 预览(image::open 不支持 RAW, 直接解码会静默失败)
                let img = crate::scanner::images::load_analysis_image(path)?;
                let hash = hasher.hash_image(&img);
                let m = metrics_of(&img);
                Some(Entry {
                    orig_index,
                    hash,
                    sharpness: m.sharpness,
                    overexposed: m.overexposed,
                    underexposed: m.underexposed,
                })
            })
            .collect()
    });

    let hashes: Vec<image_hasher::ImageHash> =
        entries.iter().map(|e| e.hash.clone()).collect();
    let groups = group_duplicates(&hashes, DUPLICATE_MAX_DISTANCE);

    // Build results: mark best in each group
    let mut results: Vec<AnalysisResult> = file_paths
        .iter()
        .map(|p| AnalysisResult {
            path: p.clone(),
            blur_score: 0.0,
            is_blurry: false,
            is_overexposed: false,
            is_underexposed: false,
            duplicate_group: None,
            is_best_in_group: false,
        })
        .collect();

    for (gi, group) in groups.iter().enumerate() {
        let gi = gi as u32;
        // 选最佳: 先看曝光是否正常, 同档内再取最锐的。
        // (旧实现只看单一"模糊分", 会在连拍组里把过曝/欠曝的那张当成最佳并打上绿色徽标)
        let best_idx = group
            .iter()
            .max_by(|&&a, &&b| {
                let ka = (!entries[a].overexposed && !entries[a].underexposed, entries[a].sharpness);
                let kb = (!entries[b].overexposed && !entries[b].underexposed, entries[b].sharpness);
                ka.partial_cmp(&kb).unwrap_or(std::cmp::Ordering::Equal)
            })
            .copied()
            .unwrap_or(group[0]);

        for &idx in group {
            // 回填真实指标: 前端把本结果 spread 覆盖第一步(模糊/曝光)的结果,
            // 若这里留 0/false, 组内照片的模糊/过曝/欠曝标记会被抹掉。
            let r = &mut results[entries[idx].orig_index];
            r.blur_score = entries[idx].sharpness;
            r.is_blurry = entries[idx].sharpness < BLUR_THRESHOLD;
            r.is_overexposed = entries[idx].overexposed;
            r.is_underexposed = entries[idx].underexposed;
            r.duplicate_group = Some(gi);
            r.is_best_in_group = idx == best_idx;
        }
    }

    tracing::info!(
        total = file_paths.len(),
        decoded = entries.len(),
        decode_failed = file_paths.len() - entries.len(),
        groups = groups.len(),
        elapsed_ms = started.elapsed().as_millis() as u64,
        "重复检测完成"
    );
    Ok(results)

    }).await
}

/// 把感知哈希距离 ≤ `max_dist` 的照片归组(并查集, 传递闭包:
/// A~B、B~C 时即使 A 与 C 距离超阈值也同组 —— 连拍序列的相邻帧正是这种形态)。
///
/// 候选对生成用分带索引代替旧的"文件大小分桶": 旧法只比较大小相差 ±16KB 的文件,
/// 同一张照片不同压缩质量(实测 q90=341KB vs q40=75KB)、或连拍中大小差异大的帧
/// 永远不会被比较, 静默漏组。分带法: 把 32 字节哈希切成 `max_dist + 1` 带,
/// 距离 ≤ max_dist 的两哈希至多有 max_dist 个带不同, 必有至少一带完全相同
/// (鸽笼原理), 故只比较"某带相同"的对不会漏掉任何应归组的对, 且与文件大小无关。
fn group_duplicates(
    hashes: &[image_hasher::ImageHash],
    max_dist: u32,
) -> Vec<Vec<usize>> {
    let n = hashes.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut x: usize) -> usize {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    }

    // 分带: 带数 = max_dist + 1(阈值 5 → 6 带), 字节均分
    let bands = (max_dist as usize + 1).max(1);
    let hash_len = hashes.first().map(|h| h.as_bytes().len()).unwrap_or(0);
    let mut buckets: std::collections::HashMap<(usize, Vec<u8>), Vec<usize>> = Default::default();
    for (i, h) in hashes.iter().enumerate() {
        let bytes = h.as_bytes();
        for b in 0..bands {
            let start = b * hash_len / bands;
            let end = (b + 1) * hash_len / bands;
            buckets.entry((b, bytes[start..end].to_vec())).or_default().push(i);
        }
    }

    let mut seen: std::collections::HashSet<(usize, usize)> = Default::default();
    for members in buckets.values() {
        for a in 0..members.len() {
            for b in (a + 1)..members.len() {
                let (i, j) = (members[a].min(members[b]), members[a].max(members[b]));
                if !seen.insert((i, j)) {
                    continue;
                }
                if hashes[i].dist(&hashes[j]) <= max_dist {
                    let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                    if ri != rj {
                        parent[ri] = rj;
                    }
                }
            }
        }
    }

    let mut by_root: std::collections::BTreeMap<usize, Vec<usize>> = Default::default();
    for i in 0..n {
        let r = find(&mut parent, i);
        by_root.entry(r).or_default().push(i);
    }
    by_root.into_values().filter(|g| g.len() > 1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 尺度无关的合成图: 固定条带数量的竖条纹(放大图像不会增加"每像素细节量")
    fn stripes(size: u32, count: u32) -> image::DynamicImage {
        let mut img = image::GrayImage::new(size, size);
        for (x, _y, p) in img.enumerate_pixels_mut() {
            let band = (x * count) / size;
            *p = image::Luma([if band % 2 == 0 { 30 } else { 220 }]);
        }
        image::DynamicImage::ImageLuma8(img)
    }

    fn temp_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("imagefilter_test_{}_{}.png", tag, std::process::id()))
    }

    #[test]
    fn laplacian_variance_is_zero_on_flat_image() {
        let flat = vec![128u8; 64 * 64];
        assert_eq!(laplacian_variance(&flat, 64, 64), 0.0);
    }

    /// 回归护栏: 旧实现衡量的是"灰度相对 mean|L| 的方差", 平滑渐变会得到巨大分数;
    /// 真正的拉普拉斯方差对无细节的线性渐变必须是 0。
    #[test]
    fn laplacian_variance_ignores_smooth_gradient() {
        let mut g = image::GrayImage::new(512, 256);
        for (_x, y, p) in g.enumerate_pixels_mut() {
            *p = image::Luma([y as u8]); // 垂直方向完美线性 0..255 → 拉普拉斯恒为 0
        }
        let img = image::DynamicImage::ImageLuma8(g);
        assert_eq!(sharpness_of(&img), 0.0);
    }

    #[test]
    fn laplacian_variance_drops_after_blur() {
        // 1px 棋盘: 拉普拉斯响应极大
        let mut sharp = image::GrayImage::new(64, 64);
        for (x, y, p) in sharp.enumerate_pixels_mut() {
            *p = image::Luma([if (x + y) % 2 == 0 { 0 } else { 255 }]);
        }
        let sharp_var = laplacian_variance(sharp.as_raw(), 64, 64);
        let blurred = image::imageops::blur(&sharp, 2.0);
        let blur_var = laplacian_variance(blurred.as_raw(), 64, 64);

        assert!(sharp_var > 100_000.0, "sharp_var={}", sharp_var);
        assert!(
            blur_var < sharp_var / 10.0,
            "blur_var={} sharp_var={}",
            blur_var,
            sharp_var
        );
    }

    #[test]
    fn laplacian_variance_handles_too_small_images() {
        assert_eq!(laplacian_variance(&[], 0, 0), 0.0);
        assert_eq!(laplacian_variance(&[1, 2, 3, 4], 2, 2), 0.0);
        assert_eq!(laplacian_variance(&[1, 2, 3], 3, 1), 0.0);
    }

    /// 归一化必须生效且幂等: 先手动缩到目标长边, 与让 sharpness_of 自己缩, 结果应一致。
    /// (这就是"阈值不随像素规模漂移"的保障 —— 实测同一内容不归一化时缩放 4 倍得分差 4 倍)
    #[test]
    fn sharpness_of_normalizes_long_edge() {
        let big = stripes(4096, 16);
        let pre = big.resize(
            BLUR_ANALYSIS_EDGE,
            BLUR_ANALYSIS_EDGE,
            image::imageops::FilterType::Triangle,
        );

        let auto = sharpness_of(&big);
        let manual = sharpness_of(&pre);
        assert!(
            (auto - manual).abs() < 1e-6 * auto.abs().max(1.0),
            "auto={} manual={}",
            auto,
            manual
        );
    }

    /// 端到端: 锐的图不能被标记模糊, 模糊的图必须被标记模糊(旧实现在这两种情况下都会给出"不模糊")
    #[test]
    fn analyze_single_flags_blurred_not_sharp() {
        let sharp_path = temp_path("sharp");
        let blur_path = temp_path("blur");
        let sharp = stripes(BLUR_ANALYSIS_EDGE, 16);
        sharp.save(&sharp_path).expect("save sharp");
        sharp.blur(6.0).save(&blur_path).expect("save blur");

        let (score_sharp, blurry_sharp, _, _) =
            analyze_single(&sharp_path).expect("analyze sharp");
        let (score_blur, blurry_blur, _, _) = analyze_single(&blur_path).expect("analyze blur");

        let _ = std::fs::remove_file(&sharp_path);
        let _ = std::fs::remove_file(&blur_path);

        assert!(!blurry_sharp, "锐图被误判模糊, score={}", score_sharp);
        assert!(blurry_blur, "模糊图未被判模糊, score={}", score_blur);
        assert!(
            score_sharp > score_blur * 10.0,
            "锐度对比不明显: sharp={} blur={}",
            score_sharp,
            score_blur
        );
    }

    /// 用户实际抱怨的场景: **主体清晰 + 背景大光圈虚化** 不能被判为模糊。
    /// 合成: 平滑渐变背景(模拟虚化, 无高频细节) + 中央一小块高频棋盘(主体, 仅占画面 4.6%)。
    /// 全图方差会被平滑背景拉低而误报, 分块取最大则能看出"有一块是清晰的"。
    #[test]
    fn sharp_subject_on_smooth_background_is_not_blurry() {
        let edge = BLUR_ANALYSIS_EDGE;
        let mut g = image::GrayImage::new(edge, edge);
        for (x, y, p) in g.enumerate_pixels_mut() {
            let on_subject = (400..620).contains(&x) && (400..620).contains(&y);
            *p = image::Luma([if on_subject {
                if (x + y) % 2 == 0 { 20 } else { 230 }
            } else {
                // 平滑渐变背景: 拉普拉斯响应恒为 0
                (40 + (x + y) / 16) as u8
            }]);
        }

        let img = image::DynamicImage::ImageLuma8(g);
        let score = sharpness_of(&img);
        assert!(
            score > BLUR_THRESHOLD,
            "主体清晰的虚化背景照片被误判为模糊, score={}",
            score
        );

        // 同内容整幅软化(连主体也糊了) → 必须判为模糊
        let soft = img.blur(6.0);
        let soft_score = sharpness_of(&soft);
        assert!(
            soft_score < BLUR_THRESHOLD,
            "整幅软化后仍未判为模糊, score={}",
            soft_score
        );
    }

    /// 感知哈希判定的基本性质: 完全相同的图距离为 0; 明显不同的图必须落在重复阈值之外;
    /// JPEG 轻微重压后的副本应比"明显不同的图"更接近原图(排序不变式)。
    #[test]
    fn duplicate_hamming_distance_orders_copies_below_threshold() {
        let hasher = image_hasher::HasherConfig::new()
            .hash_alg(image_hasher::HashAlg::DoubleGradient)
            .hash_size(16, 16)
            .to_hasher();

        let base = stripes(1024, 16);
        let identical = base.clone();

        // 明显不同的结构: 大块棋盘(与竖条纹的频率/方向都不同)
        let mut checker = image::GrayImage::new(1024, 1024);
        for (x, y, p) in checker.enumerate_pixels_mut() {
            *p = image::Luma([if (x / 32 + y / 32) % 2 == 0 { 20 } else { 235 }]);
        }
        let different = image::DynamicImage::ImageLuma8(checker);

        // 轻微重压的副本
        let mut jpeg_bytes: Vec<u8> = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_bytes, 80)
            .encode_image(&base.to_luma8())
            .expect("编码 JPEG 失败");
        let recompressed = image::load_from_memory(&jpeg_bytes).expect("解码 JPEG 失败");

        let h_base = hasher.hash_image(&base);
        let d_identical = h_base.dist(&hasher.hash_image(&identical));
        let d_recompressed = h_base.dist(&hasher.hash_image(&recompressed));
        let d_different = h_base.dist(&hasher.hash_image(&different));

        assert_eq!(d_identical, 0, "完全相同的图距离应为 0");
        assert!(
            d_different > DUPLICATE_MAX_DISTANCE,
            "明显不同的图不应落入重复阈值(阈值可能过低): dist={}",
            d_different
        );
        assert!(
            d_recompressed < d_different,
            "重压副本({})应比明显不同的图({})更接近原图",
            d_recompressed,
            d_different
        );
    }

    /// 全图无任何清晰区域(纯色/纯渐变)必须判为模糊
    #[test]
    fn flat_and_gradient_images_are_blurry() {
        let flat = image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(
            512,
            512,
            image::Luma([128]),
        ));
        assert!(sharpness_of(&flat) < BLUR_THRESHOLD);

        let mut g = image::GrayImage::new(512, 512);
        for (x, y, p) in g.enumerate_pixels_mut() {
            *p = image::Luma([(40 + (x + y) / 16) as u8]);
        }
        let grad = image::DynamicImage::ImageLuma8(g);
        assert!(sharpness_of(&grad) < BLUR_THRESHOLD);
    }

    /// 取本机 image-filter 缓存里的样张(标定/计时辅助用, 不触碰原始照片库)
    fn calibration_files(subdirs: &[&str]) -> Vec<std::path::PathBuf> {
        let mut roots: Vec<std::path::PathBuf> = Vec::new();
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            roots.push(std::path::PathBuf::from(local).join("image-filter"));
        } else if let Ok(home) = std::env::var("HOME") {
            roots.push(std::path::PathBuf::from(home).join(".cache").join("image-filter"));
        }
        let mut files = Vec::new();
        for r in &roots {
            for sub in subdirs {
                if let Ok(rd) = std::fs::read_dir(r.join(sub)) {
                    for e in rd.flatten() {
                        let p = e.path();
                        if p.extension().and_then(|x| x.to_str()) == Some("jpg") {
                            files.push(p);
                        }
                    }
                }
            }
        }
        files.sort();
        files
    }

    /// 标定/计时辅助(默认忽略): 打印真实样张在新指标下的分布与单张分析耗时。
    /// debug 构建的耗时 ≈ 用户 `tauri dev` 的体感; 加 `--release` 看生产构建。
    ///
    /// 运行: cargo test --lib bench_analyze_cache -- --ignored --nocapture
    #[test]
    #[ignore = "calibration helper — 需要本机有 image-filter 缓存样本"]
    fn bench_analyze_cache() {
        let files = calibration_files(&["preview_v3", "full_v3"]);
        if files.is_empty() {
            println!("本机没有缓存样张, 跳过");
            return;
        }

        let mut scores: Vec<f64> = Vec::new();
        let start = std::time::Instant::now();
        for f in &files {
            let t = std::time::Instant::now();
            let r = analyze_single(f);
            let ms = t.elapsed().as_secs_f64() * 1000.0;
            let name = f.file_name().unwrap().to_string_lossy().to_string();
            match r {
                Some((score, blurry, over, under)) => {
                    println!(
                        "{:>8.1} ms  score={:>10.1}  blurry={:<5} over={:<5} under={:<5}  {}",
                        ms, score, blurry, over, under, name
                    );
                    scores.push(score);
                }
                None => println!("{:>8.1} ms  <无法分析>  {}", ms, name),
            }
        }
        let total = start.elapsed().as_secs_f64();
        println!(
            "\n合计 {} 张 / 总耗时 {:.2}s / 平均 {:.1} ms 每张",
            files.len(),
            total,
            total * 1000.0 / files.len() as f64
        );
        if !scores.is_empty() {
            scores.sort_by(|a, b| a.partial_cmp(b).unwrap());
            println!(
                "score 分布: 最小 {:.1} / p10 {:.1} / 中位 {:.1} / 最大 {:.1}",
                scores[0],
                scores[scores.len() / 10],
                scores[scores.len() / 2],
                scores[scores.len() - 1]
            );
            println!(
                "被判为模糊(<{}): {} / {}",
                BLUR_THRESHOLD,
                scores.iter().filter(|x| **x < BLUR_THRESHOLD).count(),
                scores.len()
            );
        }
    }

    /// 标定辅助(默认忽略): 打印 image_hasher(256bit DoubleGradient) 的 Hamming 距离分布,
    /// 用来确定 DUPLICATE_MAX_DISTANCE。样本取自应用自身的缓存目录(preview_v3 / full_v3),
    /// 同一张源照片的 preview 与 full 互为"正样本", 不同源照片互为"负样本"
    /// —— 后者里不少是同一场景的连拍, 属于"难负样本", 正好用来判断会不会过度分组。
    ///
    /// 运行: cargo test --lib calibrate_duplicate_thresholds -- --ignored --nocapture
    #[test]
    #[ignore = "calibration helper — 需要本机有 image-filter 缓存样本"]
    fn calibrate_duplicate_thresholds() {
        let files = calibration_files(&["preview_v3", "full_v3"]);
        println!("样本文件数: {}", files.len());

        let hasher = image_hasher::HasherConfig::new()
            .hash_alg(image_hasher::HashAlg::DoubleGradient)
            .hash_size(16, 16)
            .to_hasher();

        let mut hashes: Vec<(String, image_hasher::ImageHash)> = Vec::new();
        for f in &files {
            match crate::scanner::images::load_analysis_image(f) {
                Some(img) => {
                    let name = f.file_name().unwrap().to_string_lossy().to_string();
                    hashes.push((name, hasher.hash_image(&img)));
                }
                None => println!("  跳过无法解码的样本: {}", f.display()),
            }
        }
        println!("可用哈希数(256bit DoubleGradient): {}\n", hashes.len());

        let prefix = |name: &str| name.split('_').next().unwrap_or("").to_string();
        let (mut pos, mut neg) = (Vec::new(), Vec::new());
        for i in 0..hashes.len() {
            for j in (i + 1)..hashes.len() {
                let d = hashes[i].1.dist(&hashes[j].1);
                let same = prefix(&hashes[i].0) == prefix(&hashes[j].0);
                let row = (d, hashes[i].0.clone(), hashes[j].0.clone());
                if same { pos.push(row) } else { neg.push(row) }
            }
        }

        println!("== 同源(同一张照片的 preview vs full) {} 对 ==", pos.len());
        for r in &pos {
            println!("  dist={:>3}  {} | {}", r.0, r.1, r.2);
        }

        neg.sort_by_key(|r| r.0);
        println!(
            "\n== 不同源(应判为不重复) {} 对 — 距离最小的 20 对(即最容易被误判的) ==",
            neg.len()
        );
        for r in neg.iter().take(20) {
            println!("  dist={:>3}  {} | {}", r.0, r.1, r.2);
        }

        println!("\n阈值扫描(Hamming 位):");
        for thr in [0u32, 2, 5, 8, 10, 15, 20, 30, 40] {
            let fp = neg.iter().filter(|r| r.0 <= thr).count();
            let tp = pos.iter().filter(|r| r.0 <= thr).count();
            println!(
                "  dist<={:>3}: 不同源误判 {:>2}/{}   同源命中 {:>2}/{}",
                thr, fp, neg.len(), tp, pos.len()
            );
        }
    }

    /// 标定辅助(默认忽略): 计时目录递归计数(count_folders 的核心),
    /// 用于评估"切换设备触发全盘遍历"的成本。
    ///
    /// 运行: $env:IMAGEFILTER_COUNT_PATHS="C:\Windows\System32;C:\Program Files";
    ///       cargo test --lib bench_count_folder -- --ignored --nocapture
    #[test]
    #[ignore = "calibration helper — 需要指定 IMAGEFILTER_COUNT_PATHS"]
    fn bench_count_folder() {
        let Ok(paths) = std::env::var("IMAGEFILTER_COUNT_PATHS") else {
            println!("未设置 IMAGEFILTER_COUNT_PATHS, 跳过");
            return;
        };
        for p in paths.split(';').filter(|s| !s.trim().is_empty()) {
            let path = std::path::PathBuf::from(p.trim());
            if !path.is_dir() {
                println!("跳过(不是目录): {}", path.display());
                continue;
            }
            let t = std::time::Instant::now();
            let n = crate::scanner::browse::count_photos_recursive_for_bench(&path);
            println!(
                "{:>8.2}s  照片数={:<8} {}",
                t.elapsed().as_secs_f64(),
                n,
                path.display()
            );
        }
    }

    #[test]
    fn exposure_check_luma_uses_histogram_thresholds() {
        let over = image::GrayImage::from_pixel(100, 100, image::Luma([255]));
        assert_eq!(exposure_check_luma(&over), (true, false));

        let under = image::GrayImage::from_pixel(100, 100, image::Luma([0]));
        assert_eq!(exposure_check_luma(&under), (false, true));

        let normal = image::GrayImage::from_pixel(100, 100, image::Luma([128]));
        assert_eq!(exposure_check_luma(&normal), (false, false));

        // 小面积高光不应触发过曝(100x100 中 10x10=1% < 15%)
        let mut mostly_normal = image::GrayImage::from_pixel(100, 100, image::Luma([128]));
        for (x, y, p) in mostly_normal.enumerate_pixels_mut() {
            if x < 10 && y < 10 {
                *p = image::Luma([255]);
            }
        }
        assert_eq!(exposure_check_luma(&mostly_normal), (false, false));
    }

    /// 分组必须传递闭包: A~B、B~C、A≁C 时三者同组(连拍相邻帧形态)。
    /// 旧贪心星形分组只和组内第一张比, C 会被漏掉。
    #[test]
    fn duplicate_grouping_is_transitive() {
        // 构造 32 字节哈希: A 全 0; B 与 A 差 5 位; C 与 B 差 5 位、与 A 差 10 位
        let mk = |bits: &[usize]| {
            let mut bytes = [0u8; 32];
            for &bit in bits {
                bytes[bit / 8] |= 1 << (bit % 8);
            }
            image_hasher::ImageHash::from_bytes(&bytes).unwrap()
        };
        let a = mk(&[]);
        let b = mk(&[0, 40, 80, 120, 160]);
        let c = mk(&[0, 40, 80, 120, 160, 8, 48, 88, 128, 168]);
        let far = mk(&(0..32).map(|i| i * 8).collect::<Vec<_>>());
        assert_eq!(a.dist(&b), 5);
        assert_eq!(b.dist(&c), 5);
        assert_eq!(a.dist(&c), 10);

        let groups = group_duplicates(&[a, b, c, far], DUPLICATE_MAX_DISTANCE);
        assert_eq!(groups.len(), 1, "应只有一组: {:?}", groups);
        assert_eq!(groups[0], vec![0, 1, 2]);
    }

    /// 分带索引不漏对: 两哈希的 5 个差异位分散在 5 个不同带时,
    /// 仍有 1 带相同 → 必须被生成为候选对并归组(与文件大小无关)。
    #[test]
    fn duplicate_grouping_finds_pairs_across_bands() {
        let mk = |bits: &[usize]| {
            let mut bytes = [0u8; 32];
            for &bit in bits {
                bytes[bit / 8] |= 1 << (bit % 8);
            }
            image_hasher::ImageHash::from_bytes(&bytes).unwrap()
        };
        // 带边界(字节): [0,5) [5,10) [10,16) [16,21) [21,26) [26,32)
        // 差异位落在前 5 带各 1 位, 第 6 带相同
        let a = mk(&[]);
        let b = mk(&[0, 48, 88, 136, 176]);
        assert_eq!(a.dist(&b), 5);
        let groups = group_duplicates(&[a, b], DUPLICATE_MAX_DISTANCE);
        assert_eq!(groups, vec![vec![0, 1]]);
    }

    /// 回归(用户实机: 24 张不同照片全被标"重复", 仅 1 张"最佳"):
    /// 前端用 `duplicateGroup !== undefined` 判断是否在重复组内,
    /// 而 serde 把 `None` 序列化成 JSON `null` —— `null !== undefined` 为真,
    /// 于是**每张分析过的照片**都挂上重复徽标(只有组内最佳因 isBestInGroup 例外)。
    /// 契约: 无组时字段必须缺席(前端 undefined), 有组时必须是数字。
    #[test]
    fn analysis_result_omits_duplicate_group_when_none() {
        let none = AnalysisResult {
            path: "a.jpg".into(),
            blur_score: 100.0,
            is_blurry: false,
            is_overexposed: false,
            is_underexposed: false,
            duplicate_group: None,
            is_best_in_group: false,
        };
        let v = serde_json::to_value(&none).unwrap();
        assert!(
            v.get("duplicateGroup").is_none(),
            "无重复组时 duplicateGroup 必须缺席, 实际序列化为: {}",
            v
        );

        let grouped = AnalysisResult { duplicate_group: Some(2), ..none };
        let v = serde_json::to_value(&grouped).unwrap();
        assert_eq!(v["duplicateGroup"], serde_json::json!(2));
    }

    /// 多张明显不同的合成场景不应被归为同组; 近似副本应与原图同组。
    /// (排除分组算法本身把所有图连成大组的可能 —— 实机全标重复的根因在序列化, 见上)
    #[test]
    fn distinct_scenes_are_not_grouped_but_copies_are() {
        let hasher = image_hasher::HasherConfig::new()
            .hash_alg(image_hasher::HashAlg::DoubleGradient)
            .hash_size(16, 16)
            .to_hasher();

        // 4 个结构完全不同的场景: 竖条纹 / 横条纹 / 棋盘 / 对角渐变+色块
        let vertical = stripes(512, 8);
        let mut horiz = image::GrayImage::new(512, 512);
        for (_x, y, p) in horiz.enumerate_pixels_mut() {
            *p = image::Luma([if (y / 64) % 2 == 0 { 30 } else { 220 }]);
        }
        let mut checker = image::GrayImage::new(512, 512);
        for (x, y, p) in checker.enumerate_pixels_mut() {
            *p = image::Luma([if (x / 64 + y / 64) % 2 == 0 { 20 } else { 235 }]);
        }
        let mut blocks = image::GrayImage::new(512, 512);
        for (x, y, p) in blocks.enumerate_pixels_mut() {
            let v = ((x * 255 / 512) as i32 + (y * 128 / 512) as i32
                + if x > 256 && y < 256 { 60 } else { 0 })
            .clamp(0, 255) as u8;
            *p = image::Luma([v]);
        }
        let scenes = [
            vertical.clone(),
            image::DynamicImage::ImageLuma8(horiz),
            image::DynamicImage::ImageLuma8(checker),
            image::DynamicImage::ImageLuma8(blocks),
        ];
        // 第 5 张是第 1 张的轻微重压副本, 应只与第 1 张同组
        let mut jpeg_bytes: Vec<u8> = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg_bytes, 85)
            .encode_image(&vertical.to_luma8())
            .expect("编码 JPEG 失败");
        let copy = image::load_from_memory(&jpeg_bytes).expect("解码 JPEG 失败");

        let hashes: Vec<_> = scenes
            .iter()
            .chain(std::iter::once(&copy))
            .map(|img| hasher.hash_image(img))
            .collect();
        let groups = group_duplicates(&hashes, DUPLICATE_MAX_DISTANCE);
        assert_eq!(groups, vec![vec![0, 4]], "只有原图与副本应同组: {:?}", groups);
    }

    /// 已知盲区(特征化测试, 数据见 docs/检测阈值复核.md):
    /// 分析尺度上噪声 std≥2 时, 纯噪声的拉普拉斯方差(≈20σ²)就超过模糊阈值,
    /// 即高 ISO 模糊照片会被判为清晰。若将来改指标修掉此盲区, 本测试应随之更新。
    #[test]
    fn noise_alone_can_exceed_blur_threshold() {
        let flat = image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(
            BLUR_ANALYSIS_EDGE,
            BLUR_ANALYSIS_EDGE,
            image::Luma([128]),
        ));
        let noisy = add_noise(&flat, 3.0, 7);
        assert!(
            sharpness_of(&noisy) > BLUR_THRESHOLD,
            "噪声盲区特征变化: score={}",
            sharpness_of(&noisy)
        );
    }

    /// 已知盲区: 清晰度 ∝ 对比度², 低对比锐图(雾天/雪景/粉彩)会被判为模糊。
    #[test]
    fn low_contrast_sharp_image_falls_below_blur_threshold() {
        let low = texture_scene(BLUR_ANALYSIS_EDGE, 42, 0.12);
        assert!(sharpness_of(&low) < BLUR_THRESHOLD);
        let normal = texture_scene(BLUR_ANALYSIS_EDGE, 42, 0.5);
        assert!(sharpness_of(&normal) > BLUR_THRESHOLD);
    }

    // ===== 合成图阈值复核(2026-12-26) =====
    // 没有真实照片库时, 用程序生成的图系统性扫参数, 看指标曲线与阈值位置。
    // 结论与数据摘要见 docs/检测阈值复核.md。运行:
    //   cargo test --lib synthetic_threshold_review -- --ignored --nocapture

    /// 确定性伪随机(LCG), 保证实验可复现
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            self.0 >> 33
        }
        fn f64(&mut self) -> f64 {
            self.next() as f64 / (1u64 << 31) as f64
        }
        /// Box-Muller 高斯噪声
        fn gauss(&mut self) -> f64 {
            let u1 = self.f64().max(1e-9);
            let u2 = self.f64();
            (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
        }
    }

    /// 多尺度值噪声纹理: 模拟有细节的真实场景(树叶/建筑/织物)
    fn texture_scene(size: u32, seed: u64, contrast: f64) -> image::DynamicImage {
        let mut rng = Rng(seed);
        // 各倍频程的随机网格, 双线性插值后叠加
        // 最高倍频程到像素级(1024 格): 真实照片在 1024 长边下有大量像素级细节,
        // 只到 256 格的合成图清晰度只有个位数, 与真实照片(122~400+)不在一个量级
        let octaves: Vec<(u32, f64, Vec<f64>)> = [(4u32, 0.32f64), (16, 0.24), (64, 0.18), (256, 0.14), (1024, 0.12)]
            .iter()
            .map(|&(cells, amp)| {
                let grid: Vec<f64> = (0..(cells + 1) * (cells + 1)).map(|_| rng.f64()).collect();
                (cells, amp, grid)
            })
            .collect();
        let mut g = image::GrayImage::new(size, size);
        for (x, y, p) in g.enumerate_pixels_mut() {
            let mut v = 0.0;
            for (cells, amp, grid) in &octaves {
                let fx = x as f64 / size as f64 * *cells as f64;
                let fy = y as f64 / size as f64 * *cells as f64;
                let (x0, y0) = (fx as u32, fy as u32);
                let (tx, ty) = (fx - x0 as f64, fy - y0 as f64);
                let idx = |cx: u32, cy: u32| grid[(cy * (cells + 1) + cx) as usize];
                let top = idx(x0, y0) * (1.0 - tx) + idx(x0 + 1, y0) * tx;
                let bot = idx(x0, y0 + 1) * (1.0 - tx) + idx(x0 + 1, y0 + 1) * tx;
                v += amp * (top * (1.0 - ty) + bot * ty);
            }
            // v 约在 0..1, 映射到以 128 为中心、contrast 缩放的灰度
            let gray = 128.0 + (v - 0.5) * 2.0 * 110.0 * contrast;
            *p = image::Luma([gray.clamp(0.0, 255.0) as u8]);
        }
        image::DynamicImage::ImageLuma8(g)
    }

    /// 低纹理场景: 平滑渐变 + 几个柔和色块(模拟雾天/雪地/极简构图)
    fn smooth_scene(size: u32) -> image::DynamicImage {
        let mut g = image::GrayImage::new(size, size);
        for (x, y, p) in g.enumerate_pixels_mut() {
            let dx = (x as f64 - size as f64 * 0.35) / (size as f64 * 0.22);
            let dy = (y as f64 - size as f64 * 0.45) / (size as f64 * 0.22);
            let blob = 60.0 * (-(dx * dx + dy * dy)).exp();
            let v = 90.0 + 50.0 * (y as f64 / size as f64) + blob;
            *p = image::Luma([v.clamp(0.0, 255.0) as u8]);
        }
        image::DynamicImage::ImageLuma8(g)
    }

    fn add_noise(img: &image::DynamicImage, std_dev: f64, seed: u64) -> image::DynamicImage {
        let mut rng = Rng(seed);
        let mut g = img.to_luma8();
        for p in g.pixels_mut() {
            let v = p[0] as f64 + rng.gauss() * std_dev;
            p[0] = v.clamp(0.0, 255.0) as u8;
        }
        image::DynamicImage::ImageLuma8(g)
    }

    #[test]
    #[ignore = "合成图阈值复核 — 打印指标曲线, 见 docs/检测阈值复核.md"]
    fn synthetic_threshold_review() {
        let edge = BLUR_ANALYSIS_EDGE;
        println!("\n=== 1) 清晰度 vs 模糊程度(阈值 {}) ===", BLUR_THRESHOLD);
        let scenes: Vec<(&str, image::DynamicImage)> = vec![
            ("纹理丰富", texture_scene(edge, 42, 1.0)),
            ("纹理中对比0.5", texture_scene(edge, 42, 0.5)),
            ("纹理低对比0.25", texture_scene(edge, 42, 0.25)),
            ("纹理极低对比0.12", texture_scene(edge, 42, 0.12)),
            ("低纹理平滑", smooth_scene(edge)),
        ];
        print!("{:<16}", "场景\\sigma");
        for s in [0.0f32, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 9.0] {
            print!("{:>10}", s);
        }
        println!();
        for (name, img) in &scenes {
            print!("{:<16}", name);
            for s in [0.0f32, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 9.0] {
                let score = if s == 0.0 { sharpness_of(img) } else { sharpness_of(&img.blur(s)) };
                print!("{:>10.1}", score);
            }
            println!();
        }

        println!("\n=== 2) 噪声(模拟高 ISO)对清晰度的影响 ===");
        let tex = texture_scene(edge, 42, 1.0);
        for (label, base) in [("锐图", tex.clone()), ("sigma3模糊", tex.blur(3.0)), ("sigma6模糊", tex.blur(6.0))] {
            print!("{:<12}", label);
            for std_dev in [0.0f64, 1.0, 2.0, 3.0, 5.0, 8.0, 12.0] {
                let img = if std_dev == 0.0 { base.clone() } else { add_noise(&base, std_dev, 7) };
                print!(" std={:<4} {:>8.1}", std_dev, sharpness_of(&img));
            }
            println!();
        }
        // 纯噪声/纯平坦+噪声: 分块最大值会不会被噪声块顶过阈值
        let flat = image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(edge, edge, image::Luma([128])));
        print!("{:<12}", "纯平坦");
        for std_dev in [1.0f64, 2.0, 3.0, 5.0] {
            print!(" std={:<4} {:>8.1}", std_dev, sharpness_of(&add_noise(&flat, std_dev, 7)));
        }
        println!();
        // 源图更大时归一化缩小会平均掉噪声: 4096 源 + 噪声 → 缩到 1024
        let big = texture_scene(4096, 42, 1.0);
        for (label, base) in [("4096锐图", big.clone()), ("4096 sigma12模糊", big.blur(12.0))] {
            print!("{:<16}", label);
            for std_dev in [0.0f64, 5.0, 10.0, 20.0] {
                let img = if std_dev == 0.0 { base.clone() } else { add_noise(&base, std_dev, 7) };
                print!(" std={:<4} {:>8.1}", std_dev, sharpness_of(&img));
            }
            println!();
        }

        println!("\n=== 3) 曝光阈值边界(>250 占>15% 过曝; <5 占>30% 欠曝) ===");
        for pct in [5u32, 10, 14, 15, 16, 20, 30] {
            let mut g = image::GrayImage::from_pixel(1000, 1000, image::Luma([128]));
            let n = (pct as usize) * 10_000;
            for (i, p) in g.pixels_mut().enumerate() {
                if i < n { p[0] = 255; }
            }
            println!("  高光255占{:>2}% -> over={}", pct, exposure_check_luma(&g).0);
        }
        for pct in [10u32, 20, 29, 30, 31, 40] {
            let mut g = image::GrayImage::from_pixel(1000, 1000, image::Luma([128]));
            let n = (pct as usize) * 10_000;
            for (i, p) in g.pixels_mut().enumerate() {
                if i < n { p[0] = 0; }
            }
            println!("  死黑0占{:>2}% -> under={}", pct, exposure_check_luma(&g).1);
        }
        // 亮但未裁切(雪地/白墙 245) 与 暗但有细节(夜景均值30) 不应误报
        let snow = image::GrayImage::from_pixel(512, 512, image::Luma([245]));
        println!("  全图245(雪地未裁切) -> {:?}", exposure_check_luma(&snow));
        let night = texture_scene(512, 9, 0.3).to_luma8();
        let mut night = night;
        for p in night.pixels_mut() { p[0] = (p[0] as f64 * 0.18) as u8; }
        println!("  夜景压暗x0.18 -> {:?}", exposure_check_luma(&night));

        println!("\n=== 4) 重复哈希距离 vs 变换(阈值 <={}) ===", DUPLICATE_MAX_DISTANCE);
        let hasher = image_hasher::HasherConfig::new()
            .hash_alg(image_hasher::HashAlg::DoubleGradient)
            .hash_size(16, 16)
            .to_hasher();
        let base = texture_scene(edge, 123, 1.0);
        let h_base = hasher.hash_image(&base);
        let dist = |img: &image::DynamicImage| h_base.dist(&hasher.hash_image(img));
        println!("  相同图 {}", dist(&base.clone()));
        for q in [90u8, 70, 40] {
            let mut bytes: Vec<u8> = Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, q)
                .encode_image(&base.to_luma8()).unwrap();
            let img = image::load_from_memory(&bytes).unwrap();
            println!("  JPEG重压q{} {} ({}KB)", q, dist(&img), bytes.len() / 1024);
        }
        for shift in [2u32, 4, 8, 16, 32] {
            let mut g = image::GrayImage::new(edge, edge);
            let src = base.to_luma8();
            for (x, y, p) in g.enumerate_pixels_mut() {
                let sx = (x + shift).min(edge - 1);
                *p = *src.get_pixel(sx, y);
            }
            println!("  平移{}px {}", shift, dist(&image::DynamicImage::ImageLuma8(g)));
        }
        for crop_pct in [2u32, 5, 10, 20] {
            let m = edge * crop_pct / 100;
            let cropped = base.crop_imm(m, m, edge - 2 * m, edge - 2 * m)
                .resize(edge, edge, image::imageops::FilterType::Triangle);
            println!("  裁切{}%后放大 {}", crop_pct, dist(&cropped));
        }
        for delta in [10i32, 25, -25] {
            let mut g = base.to_luma8();
            for p in g.pixels_mut() { p[0] = (p[0] as i32 + delta).clamp(0, 255) as u8; }
            println!("  亮度{:+} {}", delta, dist(&image::DynamicImage::ImageLuma8(g)));
        }
        for sigma in [1.0f32, 2.0, 4.0] {
            println!("  模糊sigma{} {}", sigma, dist(&base.blur(sigma)));
        }
        for std_dev in [3.0f64, 8.0] {
            println!("  噪声std{} {}", std_dev, dist(&add_noise(&base, std_dev, 7)));
        }
        let half = base.resize(512, 512, image::imageops::FilterType::Triangle);
        println!("  缩小到512 {}", dist(&half));
        for seed in [999u64, 555, 777] {
            println!("  不同场景seed{} {}", seed, dist(&texture_scene(edge, seed, 1.0)));
        }
        println!("  平滑场景 vs 纹理 {}", dist(&smooth_scene(edge)));
    }
}
