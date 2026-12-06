// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
//! 图库服务的契约测试。直接打 Router（`tower::ServiceExt::oneshot`），
//! 不占端口、不引 HTTP 客户端 —— 快且不会因端口占用而闪断。

// `dimensions()` / `get_pixel()` 来自 trait(`DynamicImage` 只自带 width/height), 显式引入。
use image::GenericImageView;

/// 测试专用: 从字节解出宽高（测试里不在乎这次解码开销）。
///
/// `image 0.25` 没有"从字节读尺寸"的公开 API, 所以这里真解一次内存图 —— 断言看的是
/// "服务端确实产出了这个尺寸的像素", 而不是它自称的尺寸。
fn image_dimensions_from_bytes(b: &[u8]) -> Option<(u32, u32)> {
    image::load_from_memory(b).ok().map(|i| i.dimensions())
}

#[test]
fn ensure_within_accepts_paths_inside_a_share() {
    let root = std::env::temp_dir().join(format!("ifshare_ok_{}", std::process::id()));
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let f = root.join("sub").join("a.jpg");
    std::fs::write(&f, b"x").unwrap();

    let got = image_filter_lib::server::paths::ensure_within(&[root.clone()], &f).unwrap();
    assert_eq!(got, f.canonicalize().unwrap());
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn ensure_within_rejects_parent_escape() {
    let root = std::env::temp_dir().join(format!("ifshare_up_{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let outside = root.parent().unwrap().join("ifshare_secret.txt");
    std::fs::write(&outside, b"secret").unwrap();

    // root/../ifshare_secret.txt 在字符串前缀上"看起来"在 root 附近, 必须拒绝
    let sneaky = root.join("..").join("ifshare_secret.txt");
    assert!(
        image_filter_lib::server::paths::ensure_within(&[root.clone()], &sneaky).is_err(),
        ".. 逃逸必须被拒绝"
    );
    std::fs::remove_dir_all(&root).ok();
    std::fs::remove_file(&outside).ok();
}

#[test]
fn ensure_within_rejects_prefix_lookalike_directory() {
    let base = std::env::temp_dir().join(format!("ifshare_pre_{}", std::process::id()));
    let root = base.join("photos");
    let lookalike = base.join("photos2"); // 字符串前缀相同, 但 Path::starts_with 按组件比较

    // **共享根必须真的存在**。第一版只建了 photos2, 于是 root.canonicalize() 失败 →
    // 走 `continue` 跳过 → 拒绝其实来自"共享根不存在", 而不是"按组件比较"。
    // 那种写法把 starts_with 换成字符串前缀也照样绿 —— 测试因错误的原因通过。
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&lookalike).unwrap();
    let f = lookalike.join("a.jpg");
    std::fs::write(&f, b"x").unwrap();

    assert!(
        image_filter_lib::server::paths::ensure_within(&[root.clone()], &f).is_err(),
        "photos2 不是 photos 的子目录, 必须拒绝(字符串前缀写法会在这里出错)"
    );

    // 正对照: 同一个**已存在**的共享根里, 真子目录必须被接受。
    // 没有这一条, 上面那句 is_err 也可能只是"什么都拒绝"。
    let inside = root.join("a.jpg");
    std::fs::write(&inside, b"x").unwrap();
    assert!(
        image_filter_lib::server::paths::ensure_within(&[root.clone()], &inside).is_ok(),
        "共享根内的文件必须被接受"
    );

    std::fs::remove_dir_all(&base).ok();
}

/// 对方专门要求的一条: **确实存在**、但在任何共享根之外的路径, 必须是 403 而不是 404。
#[test]
fn ensure_within_rejects_an_existing_path_outside_every_share() {
    let base = std::env::temp_dir().join(format!("ifshare_out_{}", std::process::id()));
    let root = base.join("photos");
    std::fs::create_dir_all(&root).unwrap();
    let outside = base.join("outside.txt");
    std::fs::write(&outside, b"secret").unwrap();

    let err = image_filter_lib::server::paths::ensure_within(&[root.clone()], &outside)
        .expect_err("共享根外的路径必须被拒绝");
    assert_eq!(
        err.code(),
        "forbiddenPath",
        "路径存在但在共享根外 → 必须是 forbiddenPath, 不能是 notFound"
    );

    std::fs::remove_dir_all(&base).ok();
}

/// 共享根不存在(盘没插/被删)时不该让整个请求炸掉, 只应让该根失效。
#[test]
fn ensure_within_survives_a_missing_share_root() {
    let base = std::env::temp_dir().join(format!("ifshare_miss_{}", std::process::id()));
    std::fs::create_dir_all(&base).unwrap();
    let ghost = base.join("unplugged-drive"); // 从不创建
    let real = base.join("photos");
    std::fs::create_dir_all(&real).unwrap();
    let f = real.join("a.jpg");
    std::fs::write(&f, b"x").unwrap();

    // 第一个根不存在 → 跳过; 第二个根命中 → 接受
    assert!(
        image_filter_lib::server::paths::ensure_within(&[ghost, real.clone()], &f).is_ok(),
        "一个失效的共享根不应让其余共享根一起失效"
    );

    std::fs::remove_dir_all(&base).ok();
}

#[cfg(target_os = "windows")]
#[test]
fn ensure_within_rejects_symlink_escape() {
    let base = std::env::temp_dir().join(format!("ifshare_ln_{}", std::process::id()));
    let root = base.join("photos");
    let outside = base.join("outside");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("a.jpg"), b"x").unwrap();

    // Windows 上创建符号链接需要开发者模式或管理员权限; 拿不到就跳过(不能因此让测试失败)
    if std::os::windows::fs::symlink_dir(&outside, root.join("link")).is_err() {
        println!("跳过: 本机无创建符号链接的权限");
        std::fs::remove_dir_all(&base).ok();
        return;
    }

    let via_link = root.join("link").join("a.jpg");
    assert!(
        image_filter_lib::server::paths::ensure_within(&[root.clone()], &via_link).is_err(),
        "符号链接逃逸必须被拒绝(canonicalize 后已不在共享根内)"
    );
    std::fs::remove_dir_all(&base).ok();
}

// 注意: 这里**不**放"token 是 64 位 hex / 常量时间比较"的测试。
// 鉴权原语的单测放在 auth.rs 自己的 `mod tests` 里（见 Step 4）—— 同一段断言在两个
// 文件里各写一份，在评审规则里就是"逐字重复的逻辑块"，属于缺陷。
// 集成测试只负责"必须用真实文件系统才能验"的那部分：越界判定。

// ── 媒体端点的**缓存根隔离** ─────────────────────────────────────────────────
//
// 为什么必须有这一段: `get_full_image` / `get_thumbnail_path` 会把结果写进
// `%LOCALAPPDATA%\image-filter\{full_v3,thumbnails_v2}` —— 那是**用户真实的应用数据**。
// 修复前 `full_raw_cache_is_physically_oriented_and_server_does_not_double_rotate` 直接往那里写,
// 每跑一次就留下一个 6256 字节、带 EXIF 的条目(实测本机已堆了 10 个), 反复跑无限增长。
// 测试不许动用户的应用数据。
//
// 这里**没有新增生产代码**: `images::cache_dir` 读的本来就是平台变量
// (Windows `LOCALAPPDATA`, 其他平台 `XDG_CACHE_HOME`), 我们只是把它指到临时目录。
//
// 变量是**进程级**的, 所以所有会写缓存的测试都先拿 `CACHE_ROOT_LOCK` 串起来 —— 它们互不
// 干扰, 也绝不会写进用户的真实缓存。当前只有 `full=1` 的 RAW 测试与两个缩略图测试会写缓存。
static CACHE_ROOT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 平台缓存根变量名(见 `images::cache_dir`)。两边都指走, 哪个平台都不漏。
const CACHE_ROOT_ENV_VARS: &[&str] = &["LOCALAPPDATA", "XDG_CACHE_HOME"];

struct TempCacheRoot {
    _lock: std::sync::MutexGuard<'static, ()>,
    prev: Vec<(&'static str, Option<std::ffi::OsString>)>,
    root: std::path::PathBuf,
}

impl TempCacheRoot {
    /// 缓存根 = 一个**新建的临时目录**(正常的隔离)。
    fn new(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ifcache_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&root); // 清掉上次崩溃留下的同名目录
        std::fs::create_dir_all(&root).expect("建临时缓存根");
        Self::point_at(root)
    }

    /// 缓存根 = 一个**普通文件**。`create_dir_all(文件\image-filter\...)` 必然失败,
    /// 用来制造 `images.rs` 的 `Mkdir: ...` 内部故障 —— 这正是"源文件好好的、只是磁盘/权限
    /// 有问题"那种被旧实现错报成 `unsupportedForm` 的情况。
    fn blocked_by_a_file(tag: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ifcachefile_{}_{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_file(&root);
        std::fs::write(&root, b"not a directory").expect("建占位文件");
        Self::point_at(root)
    }

    fn point_at(root: std::path::PathBuf) -> Self {
        // 中毒也要继续: 这个锁只用来串行化, 不保护任何不变量。
        let lock = CACHE_ROOT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let prev = CACHE_ROOT_ENV_VARS
            .iter()
            .map(|k| {
                let old = std::env::var_os(k);
                std::env::set_var(k, &root);
                (*k, old)
            })
            .collect();
        TempCacheRoot {
            _lock: lock,
            prev,
            root,
        }
    }

    /// 隔离出来的缓存根 —— 断言"缓存真的写在隔离位置而不是用户目录"用得上。
    fn root(&self) -> &std::path::Path {
        &self.root
    }
}

impl Drop for TempCacheRoot {
    fn drop(&mut self) {
        // 先把环境还原, 再删: 删的过程中若还有别的线程读它, 读到的也已经是原值。
        for (k, old) in &self.prev {
            match old {
                Some(v) => std::env::set_var(k, v),
                None => std::env::remove_var(k),
            }
        }
        // 目录和"占位文件"两种形态都清掉, 反复跑不留任何东西。
        std::fs::remove_dir_all(&self.root).ok();
        std::fs::remove_file(&self.root).ok();
    }
}

/// 隔离根里某个缓存子目录下的 jpg 条目数(断言隔离真的生效用)。
fn cached_jpg_count(root: &std::path::Path, subdir: &str) -> usize {
    std::fs::read_dir(root.join("image-filter").join(subdir))
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().extension().and_then(|x| x.to_str()) == Some("jpg"))
                .count()
        })
        .unwrap_or(0)
}

/// 隔离根里某个缓存子目录下的第一条 jpg（方向断言要直接读缓存文件）。
fn cached_jpg_path(root: &std::path::Path, subdir: &str) -> Option<std::path::PathBuf> {
    std::fs::read_dir(root.join("image-filter").join(subdir))
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().and_then(|x| x.to_str()) == Some("jpg"))
}

// media(缩略图/预览字节)的画质契约 ─────────────────────────────────────────
//
// 为什么这几条必须用**真文件 + 真解码**而不是 mock: 三条契约里最贵的两条
// (不放大 / 方向只上一次)只有在真走完"取缓存路径 → 解码 → 重采样"之后才看得见。
// 尤其是"方向只上一次"—— 它取决于服务端把**哪一个文件**当成方向的来源(原图 /
// 逐字节拷来的 RAW 缓存 / 我们编码器写的缓存), 假数据根本构造不出来。
//
// 另外: 断言一律从**产出的字节**再解一次尺寸, 不看服务端自报的数字,
// 否则"服务端说自己缩到了 2048"这种谎话会被原样放过。

// 四个互不相同的参考色, 亮度也拉得足够开 —— 这样"按最近色分类"能扛住 JPEG 有损压缩。
const Q_TL: [u8; 3] = [220, 30, 30];
const Q_TR: [u8; 3] = [30, 220, 30];
const Q_BL: [u8; 3] = [30, 30, 220];
const Q_BR: [u8; 3] = [240, 240, 240];

/// 源图 (x,y) 处应有的参考色: 四象限四色。
///
/// 为什么不用单色/渐变: **尺寸断言分辨不出"转置(5/7)"和"转 90°(6/8)"** —— 两者宽高
/// 完全一样。四色象限让"结果图某个位置应当来自源图哪个象限"变成可判定的。
fn quadrant_color(w: u32, h: u32, x: u32, y: u32) -> [u8; 3] {
    match (x * 2 < w, y * 2 < h) {
        (true, true) => Q_TL,
        (false, true) => Q_TR,
        (true, false) => Q_BL,
        (false, false) => Q_BR,
    }
}

/// 四个参考色里最接近 `px` 的那个(JPEG 有损, 不比逐像素相等)。
fn nearest_quadrant(px: [u8; 3]) -> [u8; 3] {
    let refs = [Q_TL, Q_TR, Q_BL, Q_BR];
    let dist2 = |c: [u8; 3]| -> i32 {
        (0..3)
            .map(|i| {
                let d = c[i] as i32 - px[i] as i32;
                d * d
            })
            .sum()
    };
    *refs.iter().min_by_key(|c| dist2(**c)).unwrap()
}

/// 往 JPEG 字节里插一个只含 Orientation 的 APP1(EXIF)段。
fn with_exif_orientation(jpeg: Vec<u8>, o: u16) -> Vec<u8> {
    let mut app1: Vec<u8> = Vec::new();
    app1.extend_from_slice(b"Exif\0\0");
    app1.extend_from_slice(b"MM\x00\x2a"); // 大端 TIFF
    app1.extend_from_slice(&8u32.to_be_bytes()); // IFD0 偏移
    app1.extend_from_slice(&1u16.to_be_bytes()); // 1 个条目
    app1.extend_from_slice(&0x0112u16.to_be_bytes()); // Orientation
    app1.extend_from_slice(&3u16.to_be_bytes()); // SHORT
    app1.extend_from_slice(&1u32.to_be_bytes()); // count
    app1.extend_from_slice(&o.to_be_bytes());
    app1.extend_from_slice(&0u16.to_be_bytes()); // padding 到 4 字节
    app1.extend_from_slice(&0u32.to_be_bytes()); // next IFD = 0

    let mut out = vec![0xFFu8, 0xD8, 0xFF, 0xE1];
    out.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
    out.extend_from_slice(&app1);
    out.extend_from_slice(&jpeg[2..]); // 去掉原 SOI 后拼接
    out
}

/// "四象限四色"的真 JPEG 字节, 可选写入 EXIF Orientation。
fn quadrant_jpeg_bytes(w: u32, h: u32, orientation: Option<u16>) -> Vec<u8> {
    let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb(quadrant_color(w, h, x, y)));
    let mut buf: Vec<u8> = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 92)
        .encode_image(&img)
        .unwrap();
    match orientation {
        Some(o) => with_exif_orientation(buf, o),
        None => buf,
    }
}

/// 造一张真 JPEG（指定尺寸），并可选地写入 EXIF Orientation。
fn write_test_jpeg(path: &std::path::Path, w: u32, h: u32, orientation: Option<u16>) {
    std::fs::write(path, quadrant_jpeg_bytes(w, h, orientation)).unwrap();
}

/// EXIF Orientation 的**标准**语义, 在测试里独立写一份(不引用任何生产实现):
/// 结果图 (x,y) 处应当取自源图的哪个坐标。
/// 结果尺寸: 1-4 保持 (W,H), 5-8 交换成 (H,W)。
fn exif_source_coord(o: u16, w: u32, h: u32, x: u32, y: u32) -> (u32, u32) {
    match o {
        1 => (x, y),                     // 正常
        2 => (w - 1 - x, y),             // 水平镜像
        3 => (w - 1 - x, h - 1 - y),     // 旋转 180°
        4 => (x, h - 1 - y),             // 垂直镜像
        5 => (y, x),                     // 转置
        6 => (y, h - 1 - x),             // 顺时针 90°
        7 => (w - 1 - y, h - 1 - x),     // 镜像转置
        8 => (w - 1 - y, x),             // 顺时针 270°
        other => panic!("不是合法的 Orientation 值: {}", other),
    }
}

/// 断言结果图确实等于"按 Orientation=o 恰好变换过一次的源图"。
///
/// 取结果图的四个象限中心, 用标准语义反推它们应当来自源图哪个坐标, 再比颜色。
/// 这一条同时能抓住三件事: 0 次(尺寸就不对)、2 次(累积旋转: 6 转两次是 180°,
/// **尺寸会回到原样**, 只有颜色/象限会错)、以及"永远用转置"这类同形错变换。
fn assert_orientation_transform(jpeg: &[u8], src_w: u32, src_h: u32, o: u16, label: &str) {
    let img = image::load_from_memory(jpeg).expect("返回的必须是可解码的图");
    let (rw, rh) = img.dimensions();
    let expected = if o <= 4 { (src_w, src_h) } else { (src_h, src_w) };
    assert_eq!(
        (rw, rh), expected,
        "{}: Orientation={} 的结果尺寸不对(源图 {}x{})",
        label, o, src_w, src_h
    );

    for (name, rx, ry) in [
        ("左上", rw / 4, rh / 4),
        ("右上", rw * 3 / 4, rh / 4),
        ("左下", rw / 4, rh * 3 / 4),
        ("右下", rw * 3 / 4, rh * 3 / 4),
    ] {
        let (sx, sy) = exif_source_coord(o, src_w, src_h, rx, ry);
        let want = quadrant_color(src_w, src_h, sx, sy);
        let px = img.get_pixel(rx, ry).0;
        assert_eq!(
            nearest_quadrant([px[0], px[1], px[2]]),
            want,
            "{}: Orientation={} 时结果图{}象限中心 ({},{}) 应来自源图 ({},{}) [期望 {:?}], 实际像素 {:?}",
            label, o, name, rx, ry, sx, sy, want, px
        );
    }
}

// media 的三个 API 都是 async 的, 所以用 `#[tokio::test]` 而不是 `#[test]`(Future 没有 `unwrap`)。
#[tokio::test]
async fn preview_downsamples_to_max_and_never_upscales() {
    let dir = std::env::temp_dir().join(format!("ifmedia_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let big = dir.join("big.jpg");
    write_test_jpeg(&big, 4000, 3000, None);
    let small = dir.join("small.jpg");
    write_test_jpeg(&small, 800, 600, None);

    let got = image_filter_lib::server::media::preview_bytes(big.to_str().unwrap(), 2048, false)
        .await
        .unwrap();
    let (w, h) = image_dimensions_from_bytes(&got).unwrap();
    assert_eq!(w.max(h), 2048, "超限必须降到 max");
    assert_eq!((w, h), (2048, 1536), "必须保持宽高比");

    let got2 = image_filter_lib::server::media::preview_bytes(small.to_str().unwrap(), 2048, false)
        .await
        .unwrap();
    let (w2, h2) = image_dimensions_from_bytes(&got2).unwrap();
    assert_eq!((w2, h2), (800, 600), "小于 max 时绝不放大");

    std::fs::remove_dir_all(&dir).ok();
}

/// 方向矩阵: 8 种 Orientation 都必须按标准语义**恰好变换一次**。
///
/// 这一条专治旧测试看不见的东西:
///   · 0 次(完全不校正) → 6/8 的宽高没互换, 尺寸就不对;
///   · 2 次(累积旋转) → 6 转两次是 180°, **尺寸又回到 1000x500** —— 只读尺寸的断言
///     对此完全无感, 只有象限颜色能分开;
///   · "永远转置"这类同形错变换 → 6 和 5 的尺寸一样, 同样只有象限颜色能分开。
///
/// 走的是 `source == requested`(非 RAW 原图)分支。
#[tokio::test]
async fn preview_orientation_matrix_matches_the_eight_exif_transforms() {
    let dir = std::env::temp_dir().join(format!("iforient8_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    for o in 1u16..=8 {
        let p = dir.join(format!("o{}.jpg", o));
        write_test_jpeg(&p, 200, 100, Some(o));
        let got = image_filter_lib::server::media::preview_bytes(p.to_str().unwrap(), 2048, false)
            .await
            .unwrap();
        assert_orientation_transform(&got, 200, 100, o, "source == requested(原图分支)");
    }

    std::fs::remove_dir_all(&dir).ok();
}

/// **全图缓存方向 + 服务端不二次旋转的回归护栏。**
///
/// 构造: 一个 `.arw` 假 RAW, 里面装一张 3000x64 的内嵌 JPEG, 且**带 EXIF Orientation=6**。
/// `get_full_image` 对"内嵌图长边 >= 3000"的 RAW 现在会先按 RAW 的 Orientation
/// **物理旋转**再以 q95 写 `full_v3` —— 因为桌面端 `<img>` 直接读这份缓存，
/// 不能假设内嵌 JPEG 自己带着 Orientation 标签。
/// 服务端随后对缓存调用 `apply_exif_orientation` 时，q95 编码器写出的缓存没有 EXIF，
/// 于是不会二次旋转。
///
/// 连查两次(第一次写缓存、第二次命中缓存)都断言尺寸与象限位置 —— 0 次或 2 次校正都会红。
/// 另外**直接读缓存文件**断言它已经是 64x3000：只测 HTTP 输出会漏掉
/// "服务端输出对、桌面缓存还是横的"这一类回归。
#[tokio::test]
async fn full_raw_cache_is_physically_oriented_and_server_does_not_double_rotate() {
    // Fix B: 这条测试会驱动 `get_full_image`, 它的缓存目录是**用户真实的**应用数据
    // (`%LOCALAPPDATA%\image-filter\full_v3`)。修复前它直接往那里写, 每跑一次留一个
    // 6256 字节、带 EXIF 的条目(实测已堆 10 个, 每次跑测试再涨一个)。
    // 现在缓存根指向临时目录, Drop 时还原 + 删干净。
    let cache = TempCacheRoot::new("rawfull");
    let cache_root = cache.root().to_path_buf();

    let dir = std::env::temp_dir().join(format!("ifrawfull_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("fake.arw");
    std::fs::write(&p, quadrant_jpeg_bytes(3000, 64, Some(6))).unwrap();
    let path = p.to_str().unwrap().to_string();

    for label in [
        "第 1 次(full=1 首次, 物理旋转后写入 full_v3 缓存)",
        "第 2 次(同一缓存命中)",
    ] {
        let got = image_filter_lib::server::media::preview_bytes(&path, 5000, true)
            .await
            .unwrap();
        assert_orientation_transform(&got, 3000, 64, 6, label);
    }

    // 桌面端 `<img>` 直接读这份缓存，所以它必须**已经是竖的**。
    // 旧实现逐字节拷贝 3000x64，这条会红；服务端输出仍然是 64x3000，只有这条能抓住。
    let cache_file = cached_jpg_path(&cache_root, "full_v3").expect("full cache entry");
    assert_eq!(
        image::image_dimensions(&cache_file).expect("cache jpg dimensions"),
        (64, 3000),
        "full_v3 缓存必须已物理旋转（桌面端没有第二道 EXIF 校正）"
    );

    // 隔离必须**真的生效**: 缓存条目要落在临时根里。没有这条断言的话, 万一哪天
    // `cache_dir()` 不再看平台变量, 这条测试会**静默**回去写用户目录。
    assert_eq!(
        cached_jpg_count(&cache_root, "full_v3"),
        1,
        "这次 full=1 应当只在隔离根里写出一条 full_v3 条目"
    );

    // 而且用完必须不留东西。
    drop(cache);
    assert!(
        !cache_root.exists(),
        "隔离的缓存根必须在测试结束后被删干净 —— 反复跑测试不许留下任何文件"
    );
    assert_eq!(cached_jpg_count(&cache_root, "full_v3"), 0);

    std::fs::remove_dir_all(&dir).ok();
}

#[tokio::test]
async fn thumbnail_returns_jpeg_bytes() {
    // 缩略图同样会写用户的 `thumbnails_v2` 缓存 → 一起隔离。
    let cache = TempCacheRoot::new("thumb");
    let cache_root = cache.root().to_path_buf();

    let dir = std::env::temp_dir().join(format!("ifthumb_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("t.jpg");
    write_test_jpeg(&p, 2000, 1500, None);

    let bytes = image_filter_lib::server::media::thumbnail_bytes(p.to_str().unwrap(), 300)
        .await
        .unwrap();
    assert_eq!(&bytes[..2], &[0xFF, 0xD8], "必须是 JPEG(SOI)");
    let (w, h) = image_dimensions_from_bytes(&bytes).unwrap();
    assert!(w.max(h) <= 300, "缩略图长边不得超过请求的 size");
    assert_eq!(cached_jpg_count(&cache_root, "thumbnails_v2"), 1);

    drop(cache);
    std::fs::remove_dir_all(&dir).ok();
}

/// size 契约的**对外**形态: 长边恒 ≤ 请求值(旧实现 `clamp(64,1024)` 会让 size=32 变成 64),
/// 比最小档位还小的请求报 `badRequest`(而不是偷偷给一张更大的图)。
#[tokio::test]
async fn thumbnail_never_returns_more_than_the_requested_size() {
    let cache = TempCacheRoot::new("thumbsize");
    let cache_root = cache.root().to_path_buf();

    let dir = std::env::temp_dir().join(format!("ifthumbsize_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let p = dir.join("t.jpg");
    write_test_jpeg(&p, 2000, 1500, None);
    let path = p.to_str().unwrap();

    for req in [150u32, 300, 600, 1024] {
        let bytes = image_filter_lib::server::media::thumbnail_bytes(path, req)
            .await
            .unwrap();
        let (w, h) = image_dimensions_from_bytes(&bytes).unwrap();
        assert!(
            w.max(h) <= req,
            "请求 size={} 却拿到 {}x{} —— 比请求值更大就是违约",
            req,
            w,
            h
        );
    }

    let err = image_filter_lib::server::media::thumbnail_bytes(path, 32)
        .await
        .unwrap_err();
    assert_eq!(
        err.code(),
        "badRequest",
        "比最小档位还小的 size 必须报错, 不许返回比请求值更大的图"
    );

    // 档位只有 150/300/600 三档 → 1024 归到 600, 一共 3 个条目(而且都在隔离根里)
    assert_eq!(cached_jpg_count(&cache_root, "thumbnails_v2"), 3);

    drop(cache);
    std::fs::remove_dir_all(&dir).ok();
}

/// 存在的、本 build 解不了的文件 → `unsupportedForm`(不是 `notFound`)。
/// 不存在的路径仍然必须是 `notFound` —— 两条都断言, 否则"所有错误都报 unsupportedForm"
/// 也能让这条通过, 而那样手机就分不清"照片被删了"和"格式打不开"。
#[tokio::test]
async fn preview_distinguishes_undecodable_from_missing() {
    let dir = std::env::temp_dir().join(format!("ifunsup_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let txt = dir.join("note.txt");
    std::fs::write(&txt, b"definitely not an image").unwrap();
    let err = image_filter_lib::server::media::preview_bytes(txt.to_str().unwrap(), 2048, false)
        .await
        .unwrap_err();
    assert_eq!(
        err.code(),
        "unsupportedForm",
        "文件存在但解不了 → unsupportedForm"
    );

    let missing = dir.join("ghost.jpg");
    let err2 = image_filter_lib::server::media::preview_bytes(missing.to_str().unwrap(), 2048, false)
        .await
        .unwrap_err();
    assert_eq!(err2.code(), "notFound", "文件不存在 → notFound");

    std::fs::remove_dir_all(&dir).ok();
}

/// **Fix D 的对外证明(一): 内部/IO 故障不许报成"格式不支持"。**
///
/// 旧实现 `source_error` 只看"请求的路径在不在": 只要源文件在, **任何**失败都是
/// `unsupportedForm`。于是"缓存目录建不出来"(磁盘满/权限/路径被占)也会被手机翻译成
/// "这个格式在电脑上也打不开", 让用户拿着一个完全没问题的文件反复重试。
///
/// 这条测试用**同一个源文件**、只换缓存环境, 逼出两个不同的码 —— 这样"源文件存在"就不是
/// 判定依据了:
///   · 缓存根被一个普通文件占住 → `create_dir_all` 失败 → 必须 `internal`;
///   · 缓存一切正常, 是文件本身解不了 → `unsupportedForm`(对照, 防止"一律报 internal")。
#[tokio::test]
async fn a_broken_cache_is_reported_as_internal_not_as_a_format_problem() {
    let dir = std::env::temp_dir().join(format!("ifinternal_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // 假 RAW: 里面**没有**任何内嵌 JPEG(`extract_largest_preview_bytes` 找不到候选),
    // 所以缓存正常时它就是一个"解不了的真 RAW"。
    let raw = dir.join("fake.arw");
    std::fs::write(&raw, b"not a raw file at all").unwrap();
    let path = raw.to_str().unwrap();

    // (1) 缓存目录建不出来 —— 磁盘/权限问题, 与照片格式无关
    {
        let _blocked = TempCacheRoot::blocked_by_a_file("blocked");
        let err = image_filter_lib::server::media::preview_bytes(path, 2048, false)
            .await
            .unwrap_err();
        assert_eq!(
            err.code(),
            "internal",
            "缓存目录建不出来是磁盘/权限问题, 不许报 unsupportedForm —— 那会让用户以为格式有问题"
        );

        // 缩略图那条路(走的是 thumb_single 的 `Mkdir: ...`)必须同样诚实
        let terr = image_filter_lib::server::media::thumbnail_bytes(path, 300)
            .await
            .unwrap_err();
        assert_eq!(terr.code(), "internal", "缩略图路径的内部故障也必须是 internal");
    }

    // (2) 同一个文件、缓存正常 → 它是**真的**解不了 → unsupportedForm
    {
        let _cache = TempCacheRoot::new("healthy");
        let err = image_filter_lib::server::media::preview_bytes(path, 2048, false)
            .await
            .unwrap_err();
        assert_eq!(
            err.code(),
            "unsupportedForm",
            "缓存没问题时, RAW 里没有可用内嵌预览就是内容/格式问题 —— 不能一律报 internal"
        );
    }

    std::fs::remove_dir_all(&dir).ok();
}

/// **Fix D 的对外证明(二): 源文件在、但**读不出来**, 也要报 `internal`。**
///
/// 这一条走的是 media 层自己那次解码(`image::open`), 那里的判据不再是字符串, 而是
/// `image::ImageError` 的类别: `IoError` = 文件在但读不动 → `internal`;
/// 其余(Decoding/...) = 内容坏了 → `unsupportedForm`。
///
/// 用一个**目录**冒充 `.jpg`: 它 `Path::exists()` 为真(所以旧实现的分支条件满足),
/// 但 `File::open` 在 Windows 报"访问被拒"、在类 Unix 报 EISDIR —— 两边都是 `IoError`。
#[tokio::test]
async fn an_unreadable_source_is_reported_as_internal_not_as_a_format_problem() {
    let dir = std::env::temp_dir().join(format!("ifunread_{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let as_dir = dir.join("locked.jpg");
    std::fs::create_dir_all(&as_dir).unwrap();
    assert!(as_dir.exists(), "夹具的前提: 这个路径必须'存在'(旧实现的判据)");
    let err = image_filter_lib::server::media::preview_bytes(as_dir.to_str().unwrap(), 2048, false)
        .await
        .unwrap_err();
    assert_eq!(
        err.code(),
        "internal",
        "存在但读不出来的源(权限/被锁/是目录)是 IO 问题, 不是不支持这个格式"
    );

    // 对照一: 同一目录里一个**真的解不了**的普通文件 → unsupportedForm(不是 internal)
    let junk = dir.join("note.jpg");
    std::fs::write(&junk, b"definitely not an image").unwrap();
    let err2 = image_filter_lib::server::media::preview_bytes(junk.to_str().unwrap(), 2048, false)
        .await
        .unwrap_err();
    assert_eq!(
        err2.code(),
        "unsupportedForm",
        "内容坏了才是 unsupportedForm —— 两个码必须真的分得开"
    );

    // 对照二: 不存在 → notFound(这条判据不能被上面的改动弄丢)
    let ghost = dir.join("ghost.jpg");
    let err3 =
        image_filter_lib::server::media::preview_bytes(ghost.to_str().unwrap(), 2048, false)
            .await
            .unwrap_err();
    assert_eq!(err3.code(), "notFound", "不存在仍然是 notFound");

    std::fs::remove_dir_all(&dir).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// 路由层: 鉴权中间件 + 共享根白名单(**必须在真 HTTP 栈上验**)
//
// 为什么这一段非要有: 上面那些 `ensure_within` 的单测证明的是"这个函数判得对",
// 而这一段要证明的是"**端点真的调了它**"。两者的差别就是漏洞本身 ——
// 一个没接白名单的端点(尤其"只读元数据"的那几个)在函数级测试里完全看不出来。
// 所以这里一律通过 `routes::router` 打真请求, 不看任何内部函数。
//
// 鉴权同理: 中间件若只挂在部分路由上, 函数级测试也发现不了, 只有逐条路径打请求才能证明。
// ════════════════════════════════════════════════════════════════════════════

use axum::body::Body;
use axum::http::{Request, StatusCode};
use image_filter_lib::server::routes::{
    PAIR_REQUEST_PATH, PAIR_STATUS_PATH, PROTECTED_PATHS, PUBLIC_PATHS,
};
use tower::ServiceExt;

/// 测试用共享根。**真在磁盘上建出来**。
///
/// 这里的两句 `assert!` 不是装饰: 本仓库出过一次"测试因错误的原因通过" —— `ensure_within`
/// 对**不存在**的共享根会 `continue` 跳过, 于是"越界被拒"看起来成立, 其实拒绝来自
/// "一个可用的共享根都没有"。夹具自己先把根建出来并证明它可 canonicalize, 后面的
/// "根内成功/根外拒绝"两条断言才真的落在白名单逻辑上。
fn route_root(tag: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!("ifroute_{}_{}", tag, std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("sub")).unwrap();
    // 非 ASCII 目录名: 中文路径在真实用户那里是常态, 而它要经过百分号编码 + UTF-8 解码
    std::fs::create_dir_all(root.join("子目录")).unwrap();
    std::fs::write(root.join("a.jpg"), b"jpegbytes").unwrap();
    std::fs::write(root.join("sub").join("b.jpg"), b"jpegbytes").unwrap();
    std::fs::write(root.join("子目录").join("c.jpg"), b"jpegbytes").unwrap();
    std::fs::write(root.join("note.txt"), b"notaphoto").unwrap();

    assert!(root.is_dir(), "夹具前提: 共享根必须真的建出来");
    assert!(
        root.canonicalize().is_ok(),
        "夹具前提: 共享根必须可 canonicalize —— 否则 ensure_within 会跳过它, 白名单测试就测了个空"
    );
    root
}

/// 打真 `routes::router` 的 app + 固定 token + 共享根。
fn route_app(tag: &str) -> (axum::Router, String, std::path::PathBuf) {
    let root = route_root(tag);
    let token = "t".repeat(64); // 与真实 token 同形(64 字符)
    let cfg = image_filter_lib::server::ServerConfig {
        read_only: false,
        enabled: true,
        port: 0,
        token: token.clone(),
        shares: vec![root.clone()],
        ..Default::default()
    };
    (
        image_filter_lib::server::routes::router(cfg.into_state()),
        token,
        root,
    )
}

/// 配对契约测试用: 一张真路由 + **可控制的状态**(窗口与状态机都直接摸)。
///
/// 端口固定 8765: 这里没有真的监听, 于是 `approved` 响应里的 URL 由配置端口拼出来 ——
/// 断言它含有 `:8765` 才有意义(用 0 的话会得到一个谁都不该去连的端口)。
fn pair_app(
    tag: &str,
) -> (
    axum::Router,
    image_filter_lib::server::ServerState,
    String,
    std::path::PathBuf,
) {
    let root = route_root(tag);
    let token = "t".repeat(64);
    let cfg = image_filter_lib::server::ServerConfig {
        read_only: false,
        enabled: true,
        port: 8765,
        token: token.clone(),
        shares: vec![root.clone()],
        ..Default::default()
    };
    let st = cfg.into_state();
    (
        image_filter_lib::server::routes::router(st.clone()),
        st,
        token,
        root,
    )
}

/// 一条配对请求(`POST /api/v1/pair/request`)。**故意不带 Authorization** ——
/// 这条端点的契约就是"手机还没有 token 也能申请"。
fn pair_post(uri: &str, body: &str) -> Request<Body> {
    Request::builder()
        .method("POST")
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

/// 合法请求体。deviceId/deviceName/appVersion 三个字段都齐(§0.2)。
const PAIR_BODY: &str =
    r#"{"deviceId":"dev-0001","deviceName":"Pixel 8","appVersion":"1.2.1"}"#;

/// 打开这台状态上的配对窗口(直接摸状态机: 契约测试要的是 HTTP 那一层的行为,
/// 打开窗口这条命令本身由 `server::mod tests` 的单测覆盖)。
fn open_window(st: &image_filter_lib::server::ServerState) {
    st.pairing
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .open_window();
}

/// 完整百分号编码(只放行 unreserved 字符)。**不能只替换反斜杠**:
/// Windows 路径里的 `\` `:` 空格, 以及中文目录名, 都必须编码后才是合法查询串。
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn get_req(uri: &str, token: Option<&str>) -> Request<Body> {
    let b = Request::builder().uri(uri);
    let b = match token {
        Some(t) => b.header("Authorization", format!("Bearer {}", t)),
        None => b,
    };
    b.body(Body::empty()).unwrap()
}

async fn json_of(res: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(res.into_body(), 8 << 20)
        .await
        .expect("响应体应当可读");
    serde_json::from_slice(&bytes).expect("错误/正常响应都必须是 JSON")
}

/// 错误体只许有 `code` 一个字段。
///
/// 这条是**规格 §5.3 的实测修正**: 一度设计过 `{ code, detail }`, 但 `detail` 等于把中文
/// 文案硬编码进 Rust, 与"文案在前端、按 key 本地化"的纪律相反。这里显式钉住字段数,
/// 免得将来有人"顺手"把 detail 加回来。
fn assert_code_only(v: &serde_json::Value, want: &str) {
    assert_eq!(v["code"], want, "错误码不对: {}", v);
    assert_eq!(
        v.as_object().map(|o| o.len()),
        Some(1),
        "错误体只许有 code 一个字段(不许加 detail): {}",
        v
    );
}

/// 这条路径是否需要 `?path=`。
fn takes_path(base: &str) -> bool {
    matches!(
        base,
        "/api/v1/browse" | "/api/v1/scan" | "/api/v1/thumb" | "/api/v1/preview"
    )
}

/// 这条路径只接受 `POST` + JSON 请求体。
///
/// 与 `takes_path` 同一个用途、同一种漂移风险: 逐条枚举 `PROTECTED_PATHS` 的测试(鉴权面、
/// 提取器契约)必须按**正确的方法**打请求, 否则 POST-only 的端点会掉进 405 —— 那是**路由**的
/// 拒绝, 与"这条路径挂上了没有/处理器回没回 `{ code }`"都无关, 测试会变成一个假红,
/// 而且红的地方还看不出原因。
fn post_only(base: &str) -> bool {
    matches!(base, "/api/v1/move")
}

/// 一条"方法正确、参数故意不完整"的探测请求(给上面两张清单用)。
///
/// 故意**不带**参数: 只吃 `path` 的端点缺 `path` → 400; POST 端点给一个空 JSON 对象 →
/// 缺必填字段 → 400。两条都落在"处理器自己必须回 `{ code }`"这条契约上。
fn probe_req(uri: &str, token: Option<&str>) -> Request<Body> {
    let base = uri.split('?').next().unwrap_or(uri);
    let is_post = post_only(base);
    let mut b = if is_post {
        Request::builder()
            .method("POST")
            .uri(uri)
            .header("content-type", "application/json")
    } else {
        Request::builder().uri(uri)
    };
    if let Some(t) = token {
        b = b.header("Authorization", format!("Bearer {}", t));
    }
    b.body(if is_post { Body::from("{}") } else { Body::empty() })
        .unwrap()
}

/// 一条**必须是 JSON 错误体**的响应: 状态码对、`content-type` 是 JSON、体恰好 `{ code }`。
///
/// 提取器拒绝(下面 `extractor_...` 那条)与路由级兜底(405/404 那一组)期望的是**同一个
/// 形状**, 所以共用这一个断言 —— 两处各写一份就会漂移, 而这一层要防的恰好是"某一类错误
/// 悄悄不遵守契约"。
async fn assert_code_contract_error(
    res: axum::response::Response,
    want_status: StatusCode,
    want_code: &str,
    label: &str,
) {
    assert_eq!(res.status(), want_status, "{} 的状态码不对", label);
    assert_eq!(
        res.headers().get("content-type").and_then(|v| v.to_str().ok()),
        Some("application/json"),
        "{} 的错误体必须是 JSON(axum 的原生拒绝是 400 + 纯文本)",
        label
    );
    // `json_of` 在纯文本上会直接 panic —— 修复前那一轮就是靠这一句变红的。
    // (现在 `router()` 外面还有一层 `normalize_residual_errors`, 它会把纯文本也改写成
    //  同样的 `{code}`, 所以"提取器类型用错"在**这个文件里**已观测不到; 分工见下面
    //  `extractor_rejections_obey_the_code_contract` 的注释。)
    assert_code_only(&json_of(res).await, want_code);
}

/// **Fix 1 的对外证明: 提取器拒绝也必须落在 `{ code }` 契约里。**
///
/// 修复前 axum 在**处理器跑起来之前**就把请求挡回去了, 回的是 400 + **纯文本**
/// (`Failed to deserialize query string`), 而规格 §5.3 给这种情况的动作很明确:
/// `badRequest` = "换一个请求"。
///
/// 手机端**今天**为什么没有因此出问题(上一轮注释在这里说得过满, 已按实测更正): M1′ 的
/// `ApiError.fromHttp(status, bodyCode)` 是 `bodyCode ?: when (status)` —— 状态码是兜底,
/// 而 400 恰好在那张兜底表的 `badRequest` 一行, 所以一口纯文本 400 到了手机上**仍然是
/// `badRequest`**。这条测试守的不是"手机今天会不会炸", 而是"服务端的响应形状自己成立":
/// 兜底表里没有 405/404 的项, 且客户端一按计划收紧解析器(从响应体读码), 纯文本立刻变成
/// 未知错误 —— 契约不该靠对端的兜底表恰好覆盖。
///
/// 覆盖分三段, 缺一段就有一个洞:
///   (1) **所有吃 `path` 的端点** —— 清单从生产代码的 `PROTECTED_PATHS` 枚举(配 `takes_path`),
///       缺 `path` → 400 + `{code:badRequest}`。上一轮的漏洞正在这里: `scan` 漏在清单外,
///       只把它一条改回 `Query<PathQ>` 时整套契约测试仍然 25/25 全绿;
///   (2) 其余受保护端点(不吃 path)发同一个请求: 只许 200 的 JSON, 或被 (1) 覆盖的 400。
///       这一段**不依赖 `takes_path` 是否同步更新** —— 将来往 `PROTECTED_PATHS` 加一条吃
///       path 的端点却忘了改 `takes_path` 时, 它照样会红;
///   (3) `size`/`max`/`full` 的**类型错误** —— 与"缺字段"是不同的拒绝路径, 必须单独测。
///
/// **诚实标注一句(实测)**: 自从 `router()` 最外层有了 `normalize_residual_errors`(见下面
/// "残余非 `{ code }` 响应"那一组), 这三段断言**同时也被那层安全网满足** —— 裸 `Query<T>`
/// 的 400 纯文本会被它改写成形状逐字节相同的 `{code:badRequest}`。所以"某个处理器回退成裸
/// 提取器"这件事在本文件里**已经观测不到**了(实测: 只把 `scan` 改回 `Query<PathQ>`, 全套
/// 依然全绿);真正把它钉住的是 lib 单测
/// `server::routes::tests::production_handlers_return_code_bodies_even_without_the_safety_net`
/// (同一张生产路由表, 但没有那层网)。这里保留三段覆盖, 是因为它们仍然是端到端的契约断言:
/// 两层都退化时它们会红。
#[tokio::test]
async fn extractor_rejections_obey_the_code_contract() {
    let (app, token, root) = route_app("extract");
    let enc = urlencode(&root.to_string_lossy());

    // (1) 吃 path 的端点: 缺 path 必须 400 + 恰好 { code: badRequest }
    let mut path_endpoints = 0usize;
    for base in PROTECTED_PATHS.iter().filter(|b| takes_path(b)) {
        path_endpoints += 1;
        let res = app
            .clone()
            .oneshot(get_req(base, Some(&token)))
            .await
            .unwrap();
        assert_code_contract_error(res, StatusCode::BAD_REQUEST, "badRequest", base).await;
    }
    // 数一下"枚举真的抓到了东西": 没有这一句, `takes_path` 哪天被改窄(比如漏掉 scan),
    // 上面那个循环会安静地少跑几条, 测试依然全绿。
    assert!(
        path_endpoints >= 4,
        "吃 path 的端点至少要有 4 条(browse/scan/thumb/preview), 实际只枚举到 {} 条 —— \
         `takes_path` 被改窄了, 这段覆盖就是空的",
        path_endpoints
    );
    assert!(
        takes_path("/api/v1/scan"),
        "scan 吃 path —— 它上一轮正是漏在这份清单里(裸回退到 Query<PathQ> 时全套测试仍绿), \
         所以单独钉一句"
    );

    // (2) 盲扫生产清单: 缺 path 只许两种结果 —— 200 的 JSON, 或 400 + {code:badRequest}。
    // 不许出现第三种(axum 的 400 + 纯文本)。这一段不看 `takes_path`, 所以它能抓住
    // "新端点进了 PROTECTED_PATHS 但没进 takes_path"。
    // 方法由 `probe_req` 按 `post_only` 决定: POST-only 的端点上发 GET 拿到的是 405,
    // 那是**路由**的拒绝, 与"提取器有没有自己回 `{ code }`"不是一回事(那会是一个假红)。
    for base in PROTECTED_PATHS {
        let res = app
            .clone()
            .oneshot(probe_req(base, Some(&token)))
            .await
            .unwrap();
        if res.status() == StatusCode::BAD_REQUEST {
            assert_code_contract_error(res, StatusCode::BAD_REQUEST, "badRequest", base).await;
        } else {
            assert_eq!(
                res.status(),
                StatusCode::OK,
                "{} 缺 path 的响应既不是 400 也不是 200 —— 契约里没有第三种",
                base
            );
            let _ = json_of(res).await; // 200 也必须是 JSON 体
        }
    }

    // (3) 类型错误(不是缺字段)
    for (label, uri) in [
        ("size 不是数字", format!("/api/v1/thumb?path={}&size=abc", enc)),
        ("max 不是数字", format!("/api/v1/preview?path={}&max=-1", enc)),
        ("full 不是布尔", format!("/api/v1/preview?path={}&full=abc", enc)),
    ] {
        let res = app
            .clone()
            .oneshot(get_req(&uri, Some(&token)))
            .await
            .unwrap();
        assert_code_contract_error(
            res,
            StatusCode::BAD_REQUEST,
            "badRequest",
            &format!("{} ({})", label, uri),
        )
        .await;
    }

    std::fs::remove_dir_all(&root).ok();
}

/// 逐条挂载路径证明: **不带 token 一律 401**, 带正 token 才真的到达处理器。
#[tokio::test]
async fn every_mounted_endpoint_requires_a_bearer_token() {
    // thumb/preview 在带正 token 那一轮会真的走到 media 层 → 可能写缩略图缓存,
    // 所以把缓存根指到临时目录(绝不动用户真实的应用数据)。
    let _cache = TempCacheRoot::new("routeauth");
    let (app, token, root) = route_app("auth");
    let enc = urlencode(&root.to_string_lossy());

    for base in PROTECTED_PATHS {
        let uri = if takes_path(base) {
            format!("{}?path={}", base, enc)
        } else {
            (*base).to_string()
        };

        // (1) 完全没有 Authorization 头
        let res = app.clone().oneshot(probe_req(&uri, None)).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNAUTHORIZED,
            "{} 没有 token 必须 401(漏挂中间件会在这里现形)",
            uri
        );
        assert_code_only(&json_of(res).await, "unauthorized");

        // (2) 错 token: 空串 / 乱码 / 长度短一位 / 长一位 / 只给 scheme 不给值
        for bad in ["", "zzz", &"t".repeat(63), &"t".repeat(65), "Bearer"] {
            let res = app
                .clone()
                .oneshot(probe_req(&uri, Some(bad)))
                .await
                .unwrap();
            assert_eq!(
                res.status(),
                StatusCode::UNAUTHORIZED,
                "{} 的错 token {:?} 必须 401",
                uri,
                bad
            );
        }

        // (3) 正 token: 这条路径必须**真的挂载着**。
        // 没有这一句, 上面那些 401 可能只是"这个路径根本不存在"—— 那测试就白写了。
        // 方法由 `probe_req` 给对(`move` 只收 POST), 所以这里的"不是 404/405"是真的在说
        // "路径挂上了", 而不是"我们发错了方法"。
        let res = app
            .clone()
            .oneshot(probe_req(&uri, Some(&token)))
            .await
            .unwrap();
        assert!(
            !matches!(
                res.status(),
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
            ),
            "{} 带正 token 却是 {} —— 说明路径没挂上, 上面 401 的断言没有意义",
            uri,
            res.status()
        );
    }

    std::fs::remove_dir_all(&root).ok();
}

/// 免鉴权的路径**只有** `ping` 一条 —— 连"不存在的路径"都不许在未鉴权时被区分出来。
///
/// 为什么未知路径也断言 401: 鉴权层套在整张路由表(含 axum 的兜底)外面, 这是刻意的
/// fail-closed 方向。做成 404 就等于给未配对的调用方一份"端点清单"探测手段;
/// 而且"更严"永远不会变成漏洞 —— 反过来(该要 token 却不要)才是。
/// 带正 token 时未挂载路径仍然是 404, 手机据此区分"服务没有这个功能"。
#[tokio::test]
async fn only_ping_is_public_and_unknown_paths_fail_closed() {
    let (app, token, root) = route_app("public");

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/ping", None))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::OK,
        "ping 是配对入口, 必须不需要 token —— 中间件若把它也罩住, 配对就永远做不成"
    );

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/nope", None))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::UNAUTHORIZED,
        "未挂载的路径在无 token 时也必须是 401(fail-closed, 不泄露端点清单)"
    );
    assert_code_only(&json_of(res).await, "unauthorized");

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/nope", Some(&token)))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::NOT_FOUND,
        "带正 token 时未挂载路径才应是 404(否则手机分不清'没有这个功能'与'token 不对')"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **本任务的核心安全断言**: 共享根之外的**真实存在**路径, 每个吃路径的端点都必须是
/// `forbiddenPath`/403 —— 包括只读元数据的 `browse`/`scan`。
#[tokio::test]
async fn every_path_endpoint_refuses_a_real_path_outside_every_share() {
    let _cache = TempCacheRoot::new("routeforbid");
    let (app, token, root) = route_app("forbid");

    // 越界目标必须**真实存在**: 403 与 404 的区别只有在"存在但不在共享根内"时才唯一
    // 指向白名单。用一个不存在的路径, 403 可能只是"canonicalize 失败"的另一种表现。
    let outside_dir = std::env::temp_dir().join(format!("ifroute_out_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::create_dir_all(&outside_dir).unwrap();
    let outside_file = outside_dir.join("secret.jpg");
    std::fs::write(&outside_file, b"secret bytes").unwrap();
    assert!(outside_file.is_file(), "夹具前提: 越界文件必须真的存在");
    assert!(
        !outside_file.starts_with(&root),
        "夹具前提: 越界文件不许落在共享根里"
    );

    for (base, target) in [
        ("/api/v1/browse", outside_dir.to_string_lossy().to_string()),
        ("/api/v1/scan", outside_dir.to_string_lossy().to_string()),
        ("/api/v1/thumb", outside_file.to_string_lossy().to_string()),
        ("/api/v1/preview", outside_file.to_string_lossy().to_string()),
    ] {
        let uri = format!("{}?path={}", base, urlencode(&target));
        let res = app
            .clone()
            .oneshot(get_req(&uri, Some(&token)))
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::FORBIDDEN,
            "{} 对共享根外的既有路径必须 403(而不是 404/200)",
            base
        );
        assert_code_only(&json_of(res).await, "forbiddenPath");
    }

    // 缩略图/预览还有一条额外要求: 拒绝时**一个字节的图片都不许给**。
    let uri = format!(
        "/api/v1/preview?path={}",
        urlencode(&outside_file.to_string_lossy())
    );
    let res = app.oneshot(get_req(&uri, Some(&token))).await.unwrap();
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
    assert!(
        !bytes.starts_with(&[0xFF, 0xD8]),
        "被拒的越界请求不许返回 JPEG 字节"
    );

    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::remove_dir_all(&root).ok();
}

/// 鉴权必须**先于**路径校验: 未配对的调用方不该通过 403/404 的差异探测磁盘上有什么。
#[tokio::test]
async fn auth_is_checked_before_the_path_whitelist() {
    let (app, _token, root) = route_app("order");
    // 一个明知越界的路径 + 明知不存在的路径: 无 token 时两者都必须是 401
    for target in [
        "C:\\Windows\\System32".to_string(),
        std::env::temp_dir().join("ifroute_ghost_never").to_string_lossy().to_string(),
    ] {
        let uri = format!("/api/v1/scan?path={}", urlencode(&target));
        let res = app.clone().oneshot(get_req(&uri, None)).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNAUTHORIZED,
            "未鉴权的请求必须先被 401 挡下, 不许泄露路径是否存在({})",
            target
        );
        assert_code_only(&json_of(res).await, "unauthorized");
    }
    std::fs::remove_dir_all(&root).ok();
}

/// 共享根**之内**: 三个浏览类端点必须正常工作, 并且字段名与 `src/types.ts` 逐字一致
/// (前端按 camelCase 的名字读, 序列化属性一旦丢了这里就红)。
#[tokio::test]
async fn paths_inside_a_share_are_served_with_the_frontend_field_names() {
    let (app, token, root) = route_app("inside");

    // ── /shares: 只吐配置里的共享根 ──
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/shares", Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_of(res).await;
    assert_eq!(
        v["shares"].as_array().map(|a| a.len()),
        Some(1),
        "共享根列表必须恰好是配置里那一个: {}",
        v
    );
    assert_eq!(
        v["shares"][0].as_str().unwrap(),
        root.to_string_lossy(),
        "手机拿到的必须是桌面端配置的那个根(它只被允许在这里面活动)"
    );

    // ── /drives: 结构原样透出(可移动优先是既有实现的事) ──
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/drives", Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_of(res).await;
    assert!(v.is_array(), "drives 必须是数组: {}", v);
    // Windows 上至少有一个卷(测试进程自己就跑在某个卷上)
    #[cfg(target_os = "windows")]
    assert!(
        !v.as_array().unwrap().is_empty(),
        "Windows 上盘符列表不该为空"
    );

    // ── /browse: 与 types.ts 的 FolderEntry 同形 ──
    let uri = format!("/api/v1/browse?path={}", urlencode(&root.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_of(res).await;
    assert_eq!(v["photoCount"], 1, "note.txt 不是照片, 只有 a.jpg 该被计入");
    assert_eq!(v["videoCount"], 0);
    assert_eq!(v["subfolderCount"], 2);
    assert_eq!(v["hasSubdirs"], true);
    let names: Vec<String> = v["subfolders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(names, vec!["sub".to_string(), "子目录".to_string()]);
    assert_eq!(
        v["subfolders"][0]["photoCount"], 1,
        "子目录显示**直接**照片数(不递归), sub 里有一张 b.jpg"
    );
    assert_eq!(v["subfolders"][0]["subfolderCount"], 0);
    assert_eq!(v["subfolders"][0]["videoCount"], 0);

    // ── /scan: 只列照片, 且有稳定的字段名 ──
    let res = app
        .clone()
        .oneshot(get_req(&uri.replace("/browse", "/scan"), Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let v = json_of(res).await;
    let arr = v.as_array().unwrap();
    assert_eq!(arr.len(), 1, "note.txt 不该出现在照片列表里: {}", v);
    assert!(arr[0]["fileName"]
        .as_str()
        .unwrap()
        .eq_ignore_ascii_case("a.jpg"));
    assert_eq!(arr[0]["isRaw"], false);
    assert_eq!(arr[0]["isVideo"], false);
    assert!(arr[0]["exif"].is_object(), "exif 必须是对象(前端无条件读它)");
    // 不直接比字符串: 服务端返回的是 `ensure_within` 给的 **canonicalize 后**的路径,
    // Windows 上它带 `\\?\` 逐字前缀。真正的要求是"它指向共享根里那个文件"。
    assert_eq!(
        std::path::Path::new(arr[0]["path"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        root.join("a.jpg").canonicalize().unwrap(),
        "path 必须指向共享根内的那个文件: {}",
        arr[0]["path"]
    );

    // ── /scan 子目录: 非 ASCII 路径要能过查询串 ──
    let sub = root.join("子目录");
    let uri = format!("/api/v1/scan?path={}", urlencode(&sub.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "中文目录名必须能被请求");
    let v = json_of(res).await;
    assert_eq!(v.as_array().unwrap().len(), 1);
    assert!(v[0]["fileName"].as_str().unwrap().eq_ignore_ascii_case("c.jpg"));

    std::fs::remove_dir_all(&root).ok();
}

/// 端到端往返: 手机从 `/scan` 拿到的 `path` 必须能被**原样**送回服务端。
///
/// 这条专治一类很容易漏的真实缺陷: 服务端返回的是 `canonicalize` 后的路径(Windows 上带
/// `\\?\` 逐字前缀)。如果它只能当展示字段用 —— 手机下一步拿着它请求缩略图就被判越界 ——
/// 列表能显示、点开却是 403/404。函数级测试看不见这个问题, 只有真往返一次才会现形。
#[tokio::test]
async fn a_path_from_scan_can_be_sent_straight_back() {
    let _cache = TempCacheRoot::new("routeround");
    let (app, token, root) = route_app("round");
    let photo = root.join("real.jpg");
    std::fs::write(&photo, quadrant_jpeg_bytes(600, 400, None)).unwrap();

    // 1) 先 scan, 拿服务端自己给出的 path
    let uri = format!("/api/v1/scan?path={}", urlencode(&root.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    let v = json_of(res).await;
    let arr = v.as_array().unwrap();
    let echoed = arr
        .iter()
        .find(|p| p["fileName"] == "real.jpg")
        .expect("real.jpg 必须在列表里")["path"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(echoed.ends_with("real.jpg"), "回送的应当是那个文件: {}", echoed);

    // 2) 原样回送 → 缩略图必须出图(白名单 + media 两边都得认这个路径)
    let uri = format!("/api/v1/thumb?path={}", urlencode(&echoed));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::OK,
        "服务端给出的 path 必须能原样回送, 否则手机列表点不开图: {}",
        echoed
    );
    let bytes = axum::body::to_bytes(res.into_body(), 8 << 20).await.unwrap();
    assert_eq!(&bytes[..2], &[0xFF, 0xD8], "回送请求也必须真的拿到 JPEG");

    // 3) 同一个回送路径也不许被判成越界(403 才是"白名单不认它")
    let uri = format!("/api/v1/browse?path={}", urlencode(&echoed));
    let res = app.oneshot(get_req(&uri, Some(&token))).await.unwrap();
    assert_ne!(
        res.status(),
        StatusCode::FORBIDDEN,
        "回送路径不许被判成越界(它是一个文件 → browse 报 notFound 才对)"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// `scan_directory` **没有 Result**(对不存在的目录返回空 Vec), 所以"空文件夹"和
/// "路径不存在/是个文件"必须由路由层自己分开 —— 否则手机上两者长得一模一样。
#[tokio::test]
async fn scan_distinguishes_empty_from_missing_and_from_a_file() {
    let (app, token, root) = route_app("empty");

    // 根内一个**真实存在**的空目录 → 200 + 空数组(这是"这里没照片", 不是错误)
    let empty = root.join("sub");
    std::fs::remove_file(empty.join("b.jpg")).unwrap();
    let uri = format!("/api/v1/scan?path={}", urlencode(&empty.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert!(
        json_of(res).await.as_array().unwrap().is_empty(),
        "空目录必须是 200 + [](手机据此显示'这个文件夹没有照片')"
    );

    // 共享根内、但不存在 → 404 notFound(不是 200 + 空数组)
    let ghost = root.join("no_such_dir");
    let uri = format!("/api/v1/scan?path={}", urlencode(&ghost.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert_code_only(&json_of(res).await, "notFound");

    // 共享根内、但给的是**文件** → 404(不能报成"空文件夹")
    let file = root.join("a.jpg");
    let uri = format!("/api/v1/scan?path={}", urlencode(&file.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::NOT_FOUND,
        "把文件当目录 scan 必须报错 —— scan_directory 会安静地返回空数组"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// 缩略图/预览端点: 共享根内的真照片必须出真 JPEG, 且参数契约(闭集/区间)原样透出。
/// 顺带证明路由层**没有**把源文件原样发出去(缓存条目数就是证据)。
#[tokio::test]
async fn thumb_and_preview_endpoints_return_jpeg_and_keep_the_size_contract() {
    let cache = TempCacheRoot::new("routejpeg");
    let cache_root = cache.root().to_path_buf();
    let (app, token, root) = route_app("jpeg");

    let photo = root.join("real.jpg");
    std::fs::write(&photo, quadrant_jpeg_bytes(1200, 900, None)).unwrap();
    let enc = urlencode(&photo.to_string_lossy());

    // thumb: 默认 size=300 → 真 JPEG, 长边 ≤ 300
    let uri = format!("/api/v1/thumb?path={}", enc);
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get("content-type").and_then(|v| v.to_str().ok()),
        Some("image/jpeg")
    );
    let bytes = axum::body::to_bytes(res.into_body(), 8 << 20).await.unwrap();
    assert_eq!(&bytes[..2], &[0xFF, 0xD8], "必须是 JPEG(SOI)");
    let (w, h) = image_dimensions_from_bytes(&bytes).unwrap();
    assert!(
        w.max(h) <= 300,
        "缩略图长边 {} 超过默认档位 300",
        w.max(h)
    );
    assert_eq!(
        cached_jpg_count(&cache_root, "thumbnails_v2"),
        1,
        "端点必须走 thumbnails_v2 缓存, 而不是把源文件直接发出去"
    );

    // preview: 真 JPEG, 长边 ≤ max
    let uri = format!("/api/v1/preview?path={}&max=600", enc);
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(res.into_body(), 8 << 20).await.unwrap();
    let (w, h) = image_dimensions_from_bytes(&bytes).unwrap();
    assert_eq!(w.max(h), 600, "超限必须降到 max 且保持比例");

    // 参数契约由 media.rs 判定, 但**必须经路由真的透出来**(400 + badRequest):
    let uri = format!("/api/v1/thumb?path={}&size=32", enc);
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    assert_code_only(&json_of(res).await, "badRequest");

    let uri = format!("/api/v1/preview?path={}&max=99999", enc);
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::BAD_REQUEST,
        "max 越界是 400 badRequest, 不是被钳成别的值"
    );
    assert_code_only(&json_of(res).await, "badRequest");

    drop(cache);
    std::fs::remove_dir_all(&root).ok();
}

/// **次要修复的对外证明: RFC 7235 的 scheme 大小写不敏感。**
///
/// 旧实现用 `strip_prefix("Bearer ")` 只认这一种精确写法, 于是 `bearer <token>` 或多一个
/// 空格都会被判成 `unauthorized` —— 而手机把 `unauthorized` 映射成"**去重新配对**",
/// 用户会为一个纯格式差异去扫码/轮换 token, 真正的原因只是大小写。
///
/// 反向断言同样重要: 放宽空白**不能**把错 token 放进来(那是把 fail-closed 松成了漏洞)。
#[tokio::test]
async fn bearer_scheme_is_case_insensitive_and_tolerates_ows() {
    let (app, token, root) = route_app("bearer");

    let authorized = |raw: String| {
        Request::builder()
            .uri("/api/v1/shares")
            .header("Authorization", raw)
            .body(Body::empty())
            .unwrap()
    };

    // (1) 这些写法都表示"带了正确的 token" → 200
    for raw in [
        format!("Bearer {}", token),
        format!("bearer {}", token),
        format!("BEARER {}", token),
        format!("BeArEr {}", token),
        format!("Bearer  {}", token),   // 多一个空格(RFC 的 `1*SP` = 一个或多个)
        format!("Bearer\t{}", token),   // Tab
        format!("Bearer {} ", token),   // 尾随 OWS(真实 HTTP 解析器本就会剥掉)
        format!(" bearer {}", token),   // 前导 OWS(同上)
        format!("\tbearer\t{}\t", token),
    ] {
        let res = app.clone().oneshot(authorized(raw.clone())).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::OK,
            "{:?} 应当被接受(scheme 大小写不敏感 + 容忍 OWS)",
            raw
        );
    }

    // (2) 放宽空白**不许**变成放行: 错 token / 错 scheme / 只有 scheme
    for raw in [
        "bearer".to_string(),                       // 没有凭证
        "bearer ".to_string(),                      // 只有空白
        "Bearer    ".to_string(),                   // 只有空白
        "Basic ".to_string() + &token,              // 别的 scheme
        "Bearerx ".to_string() + &token,            // scheme 前缀像但不是
        format!("bearer {}", &token[..63]),         // 少一位
        format!("bearer {}x", token),               // 多一位
        format!("bearer {}", token.to_uppercase()), // 大小写不同的 token(凭证本身不许模糊)
    ] {
        let res = app.clone().oneshot(authorized(raw.clone())).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNAUTHORIZED,
            "{:?} 必须仍然 401 —— 放宽的是空白与 scheme 大小写, 不是凭证本身",
            raw
        );
        assert_code_only(&json_of(res).await, "unauthorized");
    }

    std::fs::remove_dir_all(&root).ok();
}

/// **鉴权面: 公开的恰好是 `PUBLIC_PATHS`, 其余每条已挂载路径都在同一个鉴权层之后。**
///
/// 这条测试**能证明什么、不能证明什么**(上一版的名字与注释把它写成了"全仓库只有一个路由
/// 入口", 而那是它看不见的性质):
///   · **能证明(行为级)**: 从 `routes::router(state)` 逐条打请求 —— 公开面恰好
///     `PUBLIC_PATHS`(即 `ping`)、两份清单零交集、每条受保护路径无 token 一律
///     401 + `{code:unauthorized}`。三条都是"请求进来之后发生了什么";
///   · **不能证明(源码级)**: "全仓库不存在第二台 Router"。本测试只跟
///     `routes::router(state)` 说话, 第二台路由器只要没人调用它就观测不到 —— 实测: 把
///     `routes.rs`/`mod.rs` 回退到修复前、只留下这个(新的)测试文件, 这条测试**依然 `ok`**
///     (那一轮 23 passed / 2 failed, 红的是提取器与越界那几条)。第二台路由器的**删除**由
///     `mod.rs` 顶部的说明 + 代码评审负责, 不由测试负责。
///
/// (历史: 确实存在过一台**不带鉴权层**的 `server::router()`, 只挂 `ping`; 它已被整体删除,
/// 因为它是一条"谁往上挂端点谁就不需要 token"的后门。要强调的是: 删除它的**依据**从来不是
/// 这条测试 —— 这条测试在它存在时也是绿的。)
#[tokio::test]
async fn the_public_surface_is_exactly_ping_and_every_mounted_path_sits_behind_the_auth_layer() {
    let (app, _token, root) = route_app("oneentry");

    assert_eq!(
        PUBLIC_PATHS,
        &["/api/v1/ping", PAIR_REQUEST_PATH, PAIR_STATUS_PATH],
        "免鉴权路径只许有 ping + 两个配对端点(§0.2)"
    );
    for p in PROTECTED_PATHS {
        assert!(
            !PUBLIC_PATHS.contains(p),
            "{} 同时出现在两份清单里 —— 那意味着它在无 token 时可达",
            p
        );
    }

    // 逐条用**正确的方法**打公开端点(用错方法会掉进 405, 那不能证明"鉴权层放行")。
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/ping", None))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "ping 无 token 必须 200");

    // 配对状态: 未知 requestId → 404 not_found(而不是 401 —— 证明它真的在公开白名单里)。
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/pair/status?requestId=deadbeef", None))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::NOT_FOUND,
        "pair/status 无 token 也必须可达(404 未知 id, 不是 401)"
    );
    assert_code_only(&json_of(res).await, "not_found");

    // 配对请求: 窗口关着 + 坏请求体 → 400 bad_request(不是 401)。
    let res = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, "{}"))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::BAD_REQUEST,
        "pair/request 无 token 也必须可达(400 坏请求, 不是 401)"
    );
    assert_code_only(&json_of(res).await, "bad_request");

    for p in PROTECTED_PATHS {
        let res = app.clone().oneshot(get_req(p, None)).await.unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNAUTHORIZED,
            "{} 无 token 必须 401 —— 鉴权层必须罩住**每一条**已挂载的受保护路径",
            p
        );
        assert_code_only(&json_of(res).await, "unauthorized");
    }

    std::fs::remove_dir_all(&root).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// mDNS 配对的两个端点(计划 §0.2 · Task A3)
//
// 这一组钉的是**免鉴权端点的安全边界**。本项目历史上出过鉴权事故(§4.6), 所以每条
// 既要证明"无 token 能工作", 又要证明"窗口/限流/状态机真的在拦", 还要证明
// "token 绝不在批准前出现"。
// ════════════════════════════════════════════════════════════════════════════

/// 窗口开着时, 手机**不带 Bearer** 也能发起配对, 拿到 202 + `{requestId, expiresAt}`。
///
/// 同时钉两件不可退让的事: requestId 是 32 位十六进制(与 `desktopId` 同形), 以及
/// **202 响应里绝不能出现 token**(手机这时还没被批准)。
#[tokio::test]
async fn pair_request_works_without_bearer_when_window_open() {
    let (app, st, token, root) = pair_app("pair202");
    open_window(&st);

    let res = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, PAIR_BODY))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::ACCEPTED, "窗口开着时必须接受配对请求");

    let v = json_of(res).await;
    let id = v["requestId"].as_str().expect("必须有 requestId");
    assert_eq!(id.len(), 32, "requestId 是 16 字节随机数的十六进制(32 字符): {id}");
    assert!(
        id.chars().all(|c| c.is_ascii_hexdigit()),
        "requestId 必须是十六进制: {id}"
    );
    assert!(
        v["expiresAt"].as_u64().unwrap_or(0) > 0,
        "必须有 unix 毫秒的 expiresAt: {v}"
    );
    assert!(
        !v.to_string().contains(&token),
        "**202 里绝不能有 token** —— 那时还没批准: {v}"
    );
    assert_eq!(
        st.pairing.lock().unwrap_or_else(|e| e.into_inner()).snapshot().pending.len(),
        1,
        "请求必须真的进了状态机(桌面端弹窗要靠它)"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// 窗口没开(默认状态)→ 409 `pairing_closed`。这是免鉴权端点最重要的一道闸。
#[tokio::test]
async fn pair_request_returns_409_when_window_closed() {
    let (app, _st, _token, root) = pair_app("pair409");

    let res = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, PAIR_BODY))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT, "窗口关着必须回 409");
    assert_code_only(&json_of(res).await, "pairing_closed");

    std::fs::remove_dir_all(&root).ok();
}

/// 同一台设备 10 秒内第二次请求 → 429 `rate_limited`(窗口一直开着也不行)。
#[tokio::test]
async fn pair_request_rate_limited_after_one_per_10s() {
    let (app, st, _token, root) = pair_app("pair429");
    open_window(&st);

    let first = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, PAIR_BODY))
        .await
        .unwrap();
    assert_eq!(first.status(), StatusCode::ACCEPTED);

    let second = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, PAIR_BODY))
        .await
        .unwrap();
    assert_eq!(second.status(), StatusCode::TOO_MANY_REQUESTS, "10 秒内重复必须被限流");
    assert_code_only(&json_of(second).await, "rate_limited");

    std::fs::remove_dir_all(&root).ok();
}

/// 轮询: 先 `pending`, 批准后 `approved` 并带上 `{url, token, desktopName}`。
///
/// URL 必须来自**本机地址**(不受伪造 `Host` 影响), token 必须是配置里的那一枚。
/// 这两条合起来就是"批准之后手机走的是与扫码/手输完全相同的边界"。
#[tokio::test]
async fn pair_status_returns_pending_then_approved() {
    let (app, st, token, root) = pair_app("pairstatus");
    open_window(&st);

    let res = app
        .clone()
        .oneshot(pair_post(PAIR_REQUEST_PATH, PAIR_BODY))
        .await
        .unwrap();
    let challenge = json_of(res).await;
    let id = challenge["requestId"].as_str().unwrap().to_string();

    // ① pending: **此时不能出现 token**。
    let res = app
        .clone()
        .oneshot(get_req(
            &format!("{PAIR_STATUS_PATH}?requestId={id}"),
            None,
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let pending = json_of(res).await;
    assert_eq!(pending["status"], "pending");
    assert!(
        !pending.to_string().contains(&token),
        "**待确认阶段绝不能返回 token**: {pending}"
    );

    // ② 桌面端批准(命令层由单测覆盖, 这里直接驱动状态机)。
    st.pairing
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .approve(&id)
        .expect("窗口开着、请求活着, 必须能批准");

    // ③ approved: 令牌与 URL 一起给出。故意带一个**伪造 Host**, 证明它不会被采用。
    let req = Request::builder()
        .uri(format!("{PAIR_STATUS_PATH}?requestId={id}"))
        .header("Host", "evil.example:8765")
        .body(Body::empty())
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let approved = json_of(res).await;
    assert_eq!(approved["status"], "approved");
    assert_eq!(approved["token"], token, "批准后返回的必须是配置里的那一枚 token");
    let url = approved["url"].as_str().expect("approved 必须带 url");
    assert!(url.starts_with("http://"), "url 必须是 http://(LAN-only, 无 TLS): {url}");
    assert!(url.contains(":8765"), "url 必须带本次端口: {url}");
    assert!(
        !url.contains("evil.example"),
        "**绝不能采用伪造的 Host 头**: {url}"
    );
    assert!(
        approved["desktopName"].as_str().unwrap_or("").len() > 0,
        "approved 必须带 desktopName: {approved}"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// 未知 requestId → 404 `not_found`(而不是 200 的某个含糊状态)。
#[tokio::test]
async fn pair_status_unknown_is_404() {
    let (app, _st, _token, root) = pair_app("pair404");

    let res = app
        .clone()
        .oneshot(get_req(
            "/api/v1/pair/status?requestId=0123456789abcdef0123456789abcdef",
            None,
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND);
    assert_code_only(&json_of(res).await, "not_found");

    std::fs::remove_dir_all(&root).ok();
}

/// **其余端点继续 fail-closed**: 逐条枚举 `PROTECTED_PATHS`, 无 token 一律 401。
///
/// 与公开白名单是同一枚硬币的两面 —— 配对端点免鉴权**不许**顺手把别的路径也放开。
/// 用 `probe_req` 保证方法正确(POST-only 的 `move` 若用 GET 打会变成 405, 那证明不了鉴权)。
#[tokio::test]
async fn protected_paths_still_401_without_token() {
    let (app, _token, root) = route_app("still401");

    for p in &[PAIR_REQUEST_PATH, PAIR_STATUS_PATH] {
        assert!(
            !PROTECTED_PATHS.contains(p),
            "{p} 是配对端点, 不该进 PROTECTED_PATHS(§0.2 明确要求)"
        );
    }

    for base in PROTECTED_PATHS {
        let res = app
            .clone()
            .oneshot(probe_req(base, None))
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            StatusCode::UNAUTHORIZED,
            "{base} 无 token 必须仍然 401 —— 新增公开路径不许让别的端点跟着漏",
        );
        assert_code_only(&json_of(res).await, "unauthorized");
    }

    std::fs::remove_dir_all(&root).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// 残余非 `{ code }` 响应: 由 `router()` 最外层的 `map_response` 兜底
//
// 上面 `extractor_...` 那条测的是**提取器**拒绝(请求到了处理器门口才失败)。
// 这一组测的是另一种: 请求**根本没走到处理器** —— 方法不对(405)或路径没挂(404)。
// 实测(修复前, 带**正** token): 两种响应都是**空体 + 没有 `content-type`**。
// 手机端最吃亏的是 405: M1′ 的 `ApiError.fromHttp` 兜底表里没有 405, 于是"方法不对"
// 被翻译成 `internal`, 用户被告知"服务端内部错误, 请报 bug"。
//
// 兜底层只重写"status >= 400 **且** `content-type` 不是 `application/json`"的响应,
// 所以下面四条要一起证明的不是"错误被改写了", 而是**改写的边界在哪**:
// (a) 405 → JSON + badRequest; (b) 404 → JSON + notFound;
// (c) 已经是 JSON 的业务错误**保持自己的码**(状态码推不出来的那种, 例如 422 的
//     `unsupportedForm`); (d) 成功响应**逐字节**不变(二进制 JPEG / JSON 成功体)。
// ════════════════════════════════════════════════════════════════════════════

/// **(a) 已挂载端点上的错误方法 + 正 token → JSON 体, 恰好 `{ code: badRequest }`。**
///
/// 状态码仍然是 **405**(§5.3 只规定 body 的形状, 不改状态语义): 手机按体里的码决定行为,
/// 按状态码做日志/观测, 两者都不该丢。`Allow` 头也必须还在 —— 那是"正确的方法是哪个",
/// 换 body 不该把它吃掉。
#[tokio::test]
async fn a_wrong_method_on_a_mounted_endpoint_becomes_a_code_body() {
    let (app, token, root) = route_app("method405");
    let enc = urlencode(&root.to_string_lossy());

    // browse 只挂了 GET; 用 POST 打它(带正 token, 所以不是被鉴权层挡下的)
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/browse?path={}", enc))
        .header("Authorization", format!("Bearer {}", token))
        .body(Body::empty())
        .unwrap();
    let res = app.oneshot(req).await.unwrap();

    assert_eq!(
        res.headers().get("allow").and_then(|v| v.to_str().ok()),
        Some("GET,HEAD"),
        "405 的 `Allow` 头必须保留(它描述的是这次请求, 不是被换掉的 body)"
    );
    assert_code_contract_error(res, StatusCode::METHOD_NOT_ALLOWED, "badRequest", "POST /browse")
        .await;

    std::fs::remove_dir_all(&root).ok();
}

/// **(b) 未挂载路径 + 正 token → `{ code: notFound }`(不是空体)。**
///
/// 这条与现有 `only_ping_is_public_and_unknown_paths_fail_closed` 里那句状态码断言是
/// 两件事: 那里证明的是"带正 token 时确实是 404", 这里证明的是"404 也得有 `{ code }` 体"。
#[tokio::test]
async fn an_unmounted_path_with_a_valid_token_still_returns_a_code_body() {
    let (app, token, root) = route_app("unmounted");

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/nope", Some(&token)))
        .await
        .unwrap();
    assert_code_contract_error(res, StatusCode::NOT_FOUND, "notFound", "/api/v1/nope").await;

    // 对照组: 同一台路由器上, 已挂载的端点带正 token 不会变成 404 —— 免得上面那句
    // 只是因为"什么都 404"而成立。
    let res = app
        .oneshot(get_req("/api/v1/shares", Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    std::fs::remove_dir_all(&root).ok();
}

/// **(c) 已经是 JSON 的业务错误带着自己的码通过, 不许被状态码改写。**
///
/// 用的是一条**状态码推不出来**的样本: 共享根内一个存在但解不了的 `note.txt` → media 层
/// 给 422 + `unsupportedForm`。若兜底层按状态码改写, 422 那一档会变成 `badRequest` ——
/// 也就是把"这个格式打不开"说成"换个请求", 那是两种完全不同的用户动作。所以这条能真的
/// 把"透传"和"按状态码重写"两种实现分开。
///
/// 再补一条 403: 共享根外**真实存在**的路径 → `forbiddenPath`(§5.3 的语义, 不是 `notFound`)。
#[tokio::test]
async fn a_json_business_error_keeps_its_own_code_not_the_status_derived_one() {
    let _cache = TempCacheRoot::new("routenorm");
    let (app, token, root) = route_app("norm");

    // 422 + unsupportedForm
    let junk = root.join("note.txt");
    let uri = format!("/api/v1/preview?path={}", urlencode(&junk.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_code_contract_error(
        res,
        StatusCode::UNPROCESSABLE_ENTITY,
        "unsupportedForm",
        "preview 一个解不了的 .txt",
    )
    .await;

    // 403 + forbiddenPath
    let outside_dir = std::env::temp_dir().join(format!("ifroute_normout_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::create_dir_all(&outside_dir).unwrap();
    let outside_file = outside_dir.join("secret.jpg");
    std::fs::write(&outside_file, b"secret bytes").unwrap();
    assert!(outside_file.is_file(), "夹具前提: 越界文件必须真的存在");
    assert!(!outside_file.starts_with(&root), "夹具前提: 它不许在共享根里");

    let uri = format!(
        "/api/v1/preview?path={}",
        urlencode(&outside_file.to_string_lossy())
    );
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_code_contract_error(res, StatusCode::FORBIDDEN, "forbiddenPath", "越界 preview").await;

    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::remove_dir_all(&root).ok();
}

/// **(d) 成功响应逐字节原样通过 —— 兜底层不许碰它们。**
///
/// 两种代表, 断言的都是**字节**, 不是"字段值相等"(后者会被"重新序列化一遍"放过):
///   · **二进制体**: `thumb` 的响应体必须**逐字节等于它这次写进隔离缓存的那个文件**
///     (缓存根就在本测试手里, 直接从磁盘读出来比)。只要兜底层动了成功响应 —— 把 body 换成
///     JSON、或重编码一遍 —— 这里立刻不相等。比"和另一次 media 调用对比"更硬: 那条路会走到
///     `\\?\` 规范化路径 / WIC 外壳缩略图, 两次调用的缓存键与编码来源未必相同, 比出来的是
///     "两次生成是否巧合一致", 而不是"这次响应有没有被改";
///   · **JSON 成功体**: `/ping` 与 `/shares` 的字节必须与独立序列化出来的期望值完全相同。
///
/// 这条是变异验证的靶子: 把兜底层里的"status >= 400 才处理"这个早退拿掉, 缩略图会被换成
/// 一个 JSON 错误体, 这里就红。
#[tokio::test]
async fn successful_responses_pass_through_byte_for_byte() {
    let cache = TempCacheRoot::new("routenormok");
    let cache_root = cache.root().to_path_buf();
    let (app, token, root) = route_app("normok");

    // (1) 二进制: 缩略图 —— 响应体必须等于缓存里那个文件本身
    let photo = root.join("real.jpg");
    std::fs::write(&photo, quadrant_jpeg_bytes(1200, 900, None)).unwrap();
    let uri = format!("/api/v1/thumb?path={}", urlencode(&photo.to_string_lossy()));
    let res = app
        .clone()
        .oneshot(get_req(&uri, Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get("content-type").and_then(|v| v.to_str().ok()),
        Some("image/jpeg")
    );
    let bytes = axum::body::to_bytes(res.into_body(), 8 << 20).await.unwrap();
    assert_eq!(&bytes[..2], &[0xFF, 0xD8], "必须仍然是 JPEG(SOI)");

    let thumbs = cache_root.join("image-filter").join("thumbnails_v2");
    let mut entries: Vec<std::path::PathBuf> = std::fs::read_dir(&thumbs)
        .expect("缩略图必须写进隔离的缓存根")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|x| x.to_str()) == Some("jpg"))
        .collect();
    assert_eq!(entries.len(), 1, "这次请求应当只产出一个缩略图条目");
    let on_disk = std::fs::read(entries.pop().unwrap()).unwrap();
    assert_eq!(
        bytes.as_ref(),
        on_disk.as_slice(),
        "缩略图的响应体必须逐字节等于缓存里的那个文件(兜底层改写/重编码了成功响应?)"
    );

    // (2) JSON 成功体: /ping(公开) 与 /shares(受保护)—— 字节层面完全一致
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/ping", None))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(
        res.headers().get("content-type").and_then(|v| v.to_str().ok()),
        Some("application/json")
    );
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
    let want = serde_json::to_vec(&serde_json::json!({
        "name": "ImageFilter",
        "version": env!("CARGO_PKG_VERSION"),
        "requiresToken": true,
    }))
    .unwrap();
    assert_eq!(
        bytes.as_ref(),
        want.as_slice(),
        "/ping 的字节必须与独立序列化的期望值完全相同"
    );

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/shares", Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
    let want = serde_json::to_vec(&serde_json::json!({
        "shares": [root.to_string_lossy()],
    }))
    .unwrap();
    assert_eq!(
        bytes.as_ref(),
        want.as_slice(),
        "/shares 的字节必须与独立序列化的期望值完全相同"
    );

    drop(cache);
    std::fs::remove_dir_all(&root).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// Task 6: 决策端点(读/写边车)
//
// 这一段每一句都从**真 HTTP 请求**出发, 不看任何内部函数 —— 要证明的是"端点真的调了
// 白名单 / 真的调了既有的 `write_decisions`", 而不是"某个函数判得对"。
//
// 三条纪律(规格 §5.2)在这里的落点:
//   ① 绝不静默覆盖 —— 失败项的边车逐字节原样(批次那条);
//   ② 半成功态显式化 —— 批次回 `WriteSummary` 的逐项计数与 `failures[].path`;
//   ③ 未同步 ≠ 已同步 —— 没有边车/读不出来如实回 `null`, 不许拿 0/"" 冒充。
// ════════════════════════════════════════════════════════════════════════════

/// 一条写请求项(与桌面端 `DecisionWrite` 同形)。**四个字段都显式给出**: `null` 是
/// "不动这个属性", 与"缺这个键"是两件事。
fn decision_item(
    path: &std::path::Path,
    rating: Option<u8>,
    label: Option<&str>,
    clear_label: bool,
) -> serde_json::Value {
    serde_json::json!({
        "path": path.to_string_lossy(),
        "rating": rating,
        "label": label,
        "clearLabel": clear_label,
    })
}

/// 单项写请求体(数组)。
fn decision_body(
    path: &std::path::Path,
    rating: Option<u8>,
    label: Option<&str>,
    clear_label: bool,
) -> serde_json::Value {
    serde_json::Value::Array(vec![decision_item(path, rating, label, clear_label)])
}

/// 任意 `PUT`(坏请求体也走它)。`content_type = None` = 一个 `content-type` 都不发。
fn put_raw(
    uri: &str,
    token: Option<&str>,
    content_type: Option<&str>,
    body: &[u8],
) -> Request<Body> {
    let mut b = Request::builder().method("PUT").uri(uri);
    if let Some(t) = token {
        b = b.header("Authorization", format!("Bearer {}", t));
    }
    if let Some(ct) = content_type {
        b = b.header("content-type", ct);
    }
    b.body(Body::from(body.to_vec())).unwrap()
}

/// 打一次写请求, 回 (状态码, JSON 体)。响应体不是 JSON 时 `json_of` 直接 panic。
async fn put_decisions(
    app: axum::Router,
    token: Option<&str>,
    body: &serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let res = app
        .oneshot(put_raw(
            "/api/v1/decisions",
            token,
            Some("application/json"),
            &serde_json::to_vec(body).unwrap(),
        ))
        .await
        .unwrap();
    let status = res.status();
    (status, json_of(res).await)
}

/// 打一次读请求。**故意用重复键** `?paths=…&paths=…` 构造 URI —— 那是规格 §5.1 写的线上
/// 格式, 也是 `DecisionsQ` 手写 `visit_map` 的唯一理由。空切片 → 连 `?paths=` 都不发
/// (用来测"缺必填参数")。
async fn get_decisions(
    app: axum::Router,
    token: Option<&str>,
    paths: &[&std::path::Path],
) -> (StatusCode, serde_json::Value) {
    let q: Vec<String> = paths
        .iter()
        .map(|p| format!("paths={}", urlencode(&p.to_string_lossy())))
        .collect();
    let uri = if q.is_empty() {
        "/api/v1/decisions".to_string()
    } else {
        format!("/api/v1/decisions?{}", q.join("&"))
    };
    let res = app.oneshot(get_req(&uri, token)).await.unwrap();
    let status = res.status();
    (status, json_of(res).await)
}

/// 服务端回传的是 `ensure_within` 规范化后的路径(Windows 上带 `\\?\` 逐字前缀),
/// 所以比较前两边都要 canonicalize —— 直接比字符串会得到一个假的"路径不一致"。
fn canon_path(p: &std::path::Path) -> String {
    p.canonicalize().unwrap().to_string_lossy().to_string()
}

/// **主线往返: 写边车 → 读回来, 全程只走 HTTP。**
///
/// 三层断言缺一不可:
///   ① 响应是既有 `WriteSummary` 的形状(不是本层自己造的 ok/fail);
///   ② **边车真的躺在共享根里**, 且内容是桌面端的格式(`xmp:Rating="4"` / `xmp:Label="Red"`
///      —— 与桌面端同一个 `xmp.rs` 写出来的, 不可能不一致);
///   ③ 读端点回同一个值, 字段名是 `DecisionRead` 的 camelCase 形状。
#[tokio::test]
async fn decisions_round_trip_writes_the_sidecar_and_reads_it_back() {
    let (app, token, root) = route_app("dec");
    let photo = root.join("a.jpg");
    assert!(photo.is_file(), "夹具前提: route_root 建出的 a.jpg 必须真的存在");

    // ── 写: 4 星 + 红标 ──
    let (status, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), Some("red"), false),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["written"], 1, "必须报告 written=1: {}", s);
    assert_eq!(s["failed"], 0, "{}", s);
    assert_eq!(s["skipped"], 0, "{}", s);
    assert_eq!(s["degraded"], false, "{}", s);
    assert_eq!(s["failures"].as_array().map(|a| a.len()), Some(0), "{}", s);

    // ── 边车必须真的落在共享根里, 且是桌面端的写法 ──
    let sidecar = root.join("a.xmp");
    assert!(sidecar.is_file(), "边车必须由服务端写出(而不是只改了内存里的值)");
    let text = std::fs::read_to_string(&sidecar).unwrap();
    assert!(text.contains("xmp:Rating=\"4\""), "实际内容: {}", text);
    assert!(
        text.contains("xmp:Label=\"Red\""),
        "标签必须按 Adobe 认的规范写法落盘(小写 red → Red): {}",
        text
    );

    // ── 读回来: 同一个值, 同一个字段名 ──
    let (status, v) = get_decisions(app, Some(&token), &[&photo]).await;
    assert_eq!(status, StatusCode::OK);
    let arr = v.as_array().expect("读端点必须回数组");
    assert_eq!(arr.len(), 1, "{}", v);
    assert_eq!(arr[0]["rating"], 4, "{}", v);
    assert_eq!(arr[0]["label"], "red", "{}", v);
    assert_eq!(
        arr[0]["path"].as_str().unwrap(),
        canon_path(&photo),
        "回传的 path 必须是服务端真正打开的那个(规范化后的)路径: {}",
        v
    );
    assert_eq!(
        arr[0]["sidecar"].as_str().unwrap(),
        canon_path(&sidecar),
        "读到的边车路径要如实回传(状态行/调试依赖它): {}",
        v
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **读端点的线上格式是重复键 `?paths=a&paths=b`(规格 §5.1 的原文)。**
///
/// 这条不只是"数组能解出来": `serde_urlencoded` 的默认行为**读不出**重复键
/// (`Part::deserialize_seq` 被 `forward_to_deserialize_any!` 转发到 `deserialize_any`,
/// 于是每个值都走 `visit_str`) —— 派生出来的 `Vec<String>` 连**一个**值都接不住。
/// `DecisionsQ` 因此手写了 `visit_map`; 这条测试就是它的靶子。
///
/// 顺带钉住两件容易被想当然的事:
///   · 顺序与请求一致(手机是**按 path 合并**的, 不依赖顺序, 但服务端不该乱序);
///   · **没有边车的那张如实回 `null`** —— 拿 0/"" 冒充"读过"会让手机上凭空多出一个
///     0 星(纪律③: 未同步 ≠ 已同步)。
#[tokio::test]
async fn decisions_read_accepts_repeated_paths_and_keeps_the_order() {
    let (app, token, root) = route_app("decbatchread");
    let a = root.join("a.jpg");
    let b = root.join("sub").join("b.jpg");
    assert!(a.is_file() && b.is_file(), "夹具前提: 两张照片都要真的存在");

    // ① 两张都还没有边车
    let (status, v) = get_decisions(app.clone(), Some(&token), &[&a, &b]).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "重复键 ?paths=a&paths=b 必须真的能解出来(派生的 Vec<String> 会在这里 400): {}",
        v
    );
    let arr = v.as_array().unwrap();
    assert_eq!(arr.len(), 2, "两个 paths 参数必须回两条: {}", v);
    assert_eq!(arr[0]["path"].as_str().unwrap(), canon_path(&a));
    assert_eq!(arr[1]["path"].as_str().unwrap(), canon_path(&b));
    for item in arr {
        assert!(item["rating"].is_null(), "没有边车 → rating 必须是 null: {}", item);
        assert!(item["label"].is_null(), "{}", item);
        assert!(
            item["sidecar"].is_null(),
            "没有边车 → 不许编一个 sidecar 路径出来: {}",
            item
        );
    }

    // ② 一次写两张不同的值 → 逐项计数, 且合并时各自取到自己的值
    let batch = serde_json::Value::Array(vec![
        decision_item(&a, Some(2), Some("yellow"), false),
        decision_item(&b, Some(5), None, false),
    ]);
    let (status, s) = put_decisions(app.clone(), Some(&token), &batch).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["written"], 2, "两项都要写成: {}", s);
    assert_eq!(s["failures"].as_array().map(|x| x.len()), Some(0), "{}", s);

    // 故意把顺序反过来: 顺序由**请求**决定, 不由服务端内部怎么走决定
    let (status, v) = get_decisions(app, Some(&token), &[&b, &a]).await;
    assert_eq!(status, StatusCode::OK);
    let arr = v.as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["path"].as_str().unwrap(), canon_path(&b));
    assert_eq!(arr[0]["rating"], 5, "{}", v);
    assert!(arr[0]["label"].is_null(), "{}", v);
    assert_eq!(arr[1]["path"].as_str().unwrap(), canon_path(&a));
    assert_eq!(arr[1]["rating"], 2, "{}", v);
    assert_eq!(arr[1]["label"], "yellow", "{}", v);

    std::fs::remove_dir_all(&root).ok();
}

// ── 边车读不动: `rating: null` 什么时候**不是**"电脑上没有值"的证据 ────────────────
//
// 背景(对抗式审查查出来的): `xmp.rs::read_one` 把"读失败"与"确实没有值"**都**降级成
// `rating: null`。那个合同是给**桌面端**写的(桌面端把 null 读成"保留我的值", 读失败降级成
// null 对它是安全的); 手机端把同一个 null 读成"**电脑上没有星级**"的**证据** —— 右滑覆盖
// 就建立在这个证据上。于是边车被 Lightroom 之类占着(本仓库明写这是这条路径上最常见的情形)
// 的那一秒里右滑一次, 电脑上的 4-5 星会被静默覆盖。协议因此给每一项加了**可选**的
// `sidecarReadable`: `false` = 边车存在但读不动, 那个 null 不是证据; 缺字段/true = 正常读。
//
// 这一组从**真 HTTP 请求**出发, 用**磁盘上真实的边车**造出"读不动", 不 mock 任何一层。

/// 一份**合法**的 XMP 边车, 但**没有** `xmp:Rating`/`xmp:Label` —— 这是"读到了, 只是没有值"。
/// 它与"读不动"在线上**只差** `sidecarReadable` 一个键(见下面最锋利的那条测试)。
const XMP_WITHOUT_ANY_DECISION: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"/>
 </rdf:RDF>
</x:xmpmeta>"#;

/// 一份带 4 星的合法边车(对照组: "读到了**并且**有值").
const XMP_WITH_RATING_4: &str = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="4"/>
 </rdf:RDF>
</x:xmpmeta>"#;

/// 边车大小上限(`xmp::XMP_SIZE_LIMIT` = 1MB)。`xmp` 是**私有**模块, 集成测试够不到那个
/// 常量, 所以这里抄一份 —— 它一旦变了, 下面"超限 ⇒ 读不动"的测试会**响亮地**失败
/// (那两张的 `rating` 会变回可读的 null 而 `sidecarReadable` 不再出现), 不会被静默跳过。
const SIDECAR_SIZE_LIMIT: usize = 1024 * 1024;

/// 一项的键集合(排序)。用来钉"新字段是**唯一**的改动": 既有的键一个都不许多、不许少。
fn key_set(item: &serde_json::Value) -> Vec<String> {
    let mut keys: Vec<String> = item
        .as_object()
        .expect("决策项必须是 JSON 对象")
        .keys()
        .cloned()
        .collect();
    keys.sort();
    keys
}

/// **正常读不许发这个键.** 三种"读到了但没有值"(没有边车 / 空边车 / 合法 XMP 但没有属性)
/// 加一种"读到了且有值"逐项验过。
///
/// 这是线上契约的另一半: 手机端把"缺字段"与 `true` 当**同一个意思**, 所以正常的读多发一个
/// 键就是噪音 —— 而且是**新**噪音, 老客户端看到的字节本不该变。
#[tokio::test]
async fn decisions_read_omits_the_sidecar_signal_when_the_read_succeeded() {
    let (app, token, root) = route_app("decsignalok");
    let no_sidecar = root.join("a.jpg"); // ① 连边车都没有
    let empty = root.join("sub").join("b.jpg"); // ② 0 字节边车
    let xmp_no_value = root.join("子目录").join("c.jpg"); // ③ 合法 XMP 但没有决策属性
    let with_value = root.join("d.jpg"); // ④ 读到了**并且**有值

    std::fs::write(root.join("sub").join("b.xmp"), b"").unwrap();
    std::fs::write(root.join("子目录").join("c.xmp"), XMP_WITHOUT_ANY_DECISION).unwrap();
    std::fs::write(&with_value, b"jpegbytes").unwrap();
    std::fs::write(root.join("d.xmp"), XMP_WITH_RATING_4).unwrap();

    // 夹具前提: 三个边车必须真的躺在磁盘上(否则"读成功"是假的)
    assert!(root.join("sub").join("b.xmp").is_file(), "夹具前提: 空边车要真的存在");
    assert!(
        root.join("子目录").join("c.xmp").is_file(),
        "夹具前提: 合法 XMP 边车要真的存在"
    );
    assert!(root.join("d.xmp").is_file(), "夹具前提: 有值的边车要真的存在");

    let (status, v) = get_decisions(
        app,
        Some(&token),
        &[&no_sidecar, &empty, &xmp_no_value, &with_value],
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{}", v);
    let arr = v.as_array().expect("读端点必须回数组");
    assert_eq!(arr.len(), 4, "{}", v);

    for item in &arr[..3] {
        assert!(item["rating"].is_null(), "三种'没有值'都必须是 null: {}", item);
        assert!(item["label"].is_null(), "{}", item);
    }
    assert_eq!(arr[3]["rating"], 4, "对照组必须真的读到值: {}", v);

    for item in arr {
        assert!(
            item.get("sidecarReadable").is_none(),
            "读成功(**含**'没有边车'/'空边车'/'XMP 里没有值')不许发这个键 —— \
             手机端把缺字段与 true 当同一个意思, 多发一个键就是线上格式的噪音: {}",
            item
        );
        assert_eq!(
            key_set(item),
            vec!["label", "path", "rating", "sidecar"],
            "正常读的线上形状必须与**本字段出现之前**逐字相同: {}",
            item
        );
    }

    // `sidecar` 与"这个键"是两回事: 没有边车 → null; 有边车且读到了 → 如实回传
    assert!(arr[0]["sidecar"].is_null(), "没有边车不许编一个路径出来: {}", arr[0]);
    assert!(
        arr[1]["sidecar"].is_string(),
        "空边车也是一个**读到了**的边车: {}",
        arr[1]
    );
    assert!(arr[2]["sidecar"].is_string(), "{}", arr[2]);

    std::fs::remove_dir_all(&root).ok();
}

/// **边车存在但读不动 ⇒ `sidecarReadable: false`.** 三种机制各来一份**真在磁盘上**的边车,
/// 每一种都命中 `read_text_limited`/`looks_like_xmp` 里**已经存在**的那条失败分支:
///   ① 超过 1MB 上限(`Err(TooLarge)`);
///   ② UTF-16 BOM(`Err(Encoding)`);
///   ③ 读得出来但内容不是 XMP(`looks_like_xmp` 挡住 —— 桌面端的写法器同样拒绝碰它)。
///
/// 三者在既有契约里都降级成 `rating: null`, 而这里必须**都**报 false: 手机端分不出来的话,
/// 那个 null 就会被当成"电脑上没有星级"的证据。
#[tokio::test]
async fn decisions_read_marks_a_sidecar_it_could_not_read_as_false() {
    let (app, token, root) = route_app("decsignalbad");
    let oversized = root.join("a.jpg");
    let utf16 = root.join("sub").join("b.jpg");
    let not_xmp = root.join("子目录").join("c.jpg");
    let with_value = root.join("d.jpg"); // 同一批里的对照: 读得到值的那张

    // ① 超限: 先写合法内容再撑过上限 —— 免得它"因为不是 XMP"才失败, 那样测的就不是大小这一档
    let mut big = XMP_WITH_RATING_4.as_bytes().to_vec();
    big.resize(SIDECAR_SIZE_LIMIT + 1, b' ');
    std::fs::write(root.join("a.xmp"), &big).unwrap();
    // ② UTF-16 BOM
    std::fs::write(root.join("sub").join("b.xmp"), [0xFFu8, 0xFE, b'<', 0x00]).unwrap();
    // ③ 读得出来, 但不是 XMP
    std::fs::write(root.join("子目录").join("c.xmp"), b"definitely not xmp").unwrap();
    // ④ 对照
    std::fs::write(&with_value, b"jpegbytes").unwrap();
    std::fs::write(root.join("d.xmp"), XMP_WITH_RATING_4).unwrap();

    // 夹具前提: 三份"读不动"的边车必须**真的存在**(否则测成了"没有边车", 那不是同一件事)
    let bad = [
        root.join("a.xmp"),
        root.join("sub").join("b.xmp"),
        root.join("子目录").join("c.xmp"),
    ];
    for p in &bad {
        assert!(p.is_file(), "夹具前提: {} 必须真的在磁盘上", p.display());
    }
    assert!(
        std::fs::metadata(&bad[0]).unwrap().len() > SIDECAR_SIZE_LIMIT as u64,
        "夹具前提: ① 必须真的超过上限(否则它其实是可读的)"
    );

    let (status, v) = get_decisions(
        app,
        Some(&token),
        &[&oversized, &utf16, &not_xmp, &with_value],
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "读不动**不是**请求级错误: 200 体里逐项如实标出来, 错误体仍然只有 {{ code }}: {}",
        v
    );
    let arr = v.as_array().unwrap();
    assert_eq!(arr.len(), 4, "{}", v);

    for (i, item) in arr[..3].iter().enumerate() {
        assert_eq!(
            item["sidecarReadable"], false,
            "第 {} 份边车存在但读不动 ⇒ 必须 false(缺这个键会让手机把 null 当成'没有值'的证据): {}",
            i + 1,
            item
        );
        assert!(item["rating"].is_null(), "既有契约不变: 读不动仍然是 null: {}", item);
        assert!(item["label"].is_null(), "{}", item);
        assert!(
            item["sidecar"].is_string(),
            "边车必须如实回传(证明这次失败不是'找不到边车'): {}",
            item
        );
        assert_eq!(
            key_set(item),
            vec!["label", "path", "rating", "sidecar", "sidecarReadable"],
            "新字段是**唯一**的改动: {}",
            item
        );
    }

    // ④ 对照: 同一份响应里读得到值的那张, 值照旧, 而且**没有**这个键(信号不泄漏)
    assert_eq!(arr[3]["rating"], 4, "{}", v);
    assert!(
        arr[3].get("sidecarReadable").is_none(),
        "信号不许泄漏到同一批里的正常项: {}",
        arr[3]
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **权限被拒的那一档(即问题清单里的 "permission"): 边车在位、但这次读被系统拒了。**
///
/// 夹具是**真 ACL**: 用 `icacls` 给边车加一条 deny 读的 ACE。只加在**本测试刚建出来的**
/// 临时文件上, 且由 `AclDenyGuard` 在 `Drop` 里必撤 —— 带 deny 的文件连删除都会被拒, 所以
/// 清理不能只写在函数末尾: panic 展开时 `Drop` 仍然会跑。
///
/// 为什么值得单开一条(而不是"反正超限那条已经覆盖了"): 这一档的现实形状最难被误判 ——
/// deny 之后 `is_file()` 与 `metadata` **仍然成功**(实测: 属性查询照常, 只有
/// `std::fs::read` 得到 ERROR_ACCESS_DENIED(5)), 也就是"边车看得见、值读不出来"。
/// 它与"没有边车"在线上长得**一模一样**(都是 null), 只有这一位信号能分开。
///
/// ⚠️ 这个夹具要 `spawn` 一个 `icacls`(Windows 自带)。跑不成时**大声失败**而不是静默跳过
/// —— 静默跳过的测试等于没有。
#[cfg(target_os = "windows")]
#[tokio::test]
async fn decisions_read_marks_a_permission_denied_sidecar_as_false() {
    /// 撤 deny 的 RAII: 展开(panic)时也要跑到, 否则 %TEMP% 里留一个删不掉的边车。
    struct AclDenyGuard {
        path: std::path::PathBuf,
        who: String,
        armed: bool,
    }

    impl Drop for AclDenyGuard {
        fn drop(&mut self) {
            if self.armed {
                let _ = std::process::Command::new("icacls")
                    .arg(&self.path)
                    .arg("/remove:d")
                    .arg(&self.who)
                    .output();
            }
        }
    }

    fn icacls_deny_read(path: &std::path::Path) -> AclDenyGuard {
        let user = std::env::var("USERNAME")
            .expect("Windows 上必须有 USERNAME —— '权限被拒'这个夹具靠它指定被拒的人");
        let who = match std::env::var("USERDOMAIN") {
            Ok(d) if !d.is_empty() => format!("{}\\{}", d, user),
            _ => user,
        };
        let out = std::process::Command::new("icacls")
            .arg(path)
            .arg("/deny")
            .arg(format!("{}:(R)", who))
            .output()
            .expect("icacls 必须能跑起来(Windows 自带; 跑不了说明本环境不允许创建进程)");
        assert!(
            out.status.success(),
            "夹具前提: icacls 加 deny 必须成功({}): {}{}",
            who,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        AclDenyGuard { path: path.to_path_buf(), who, armed: true }
    }

    let (app, token, root) = route_app("decacl");
    let photo = root.join("a.jpg");

    // 起点: 5 星 —— "右滑保留"就是拿这个 null 当证据去覆盖, 所以这一档误报的代价最大
    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(5), None, false),
    )
    .await;
    assert_eq!(s["written"], 1, "夹具前提: 5 星边车要真的写出来: {}", s);
    let sidecar = root.join("a.xmp");
    let want_sidecar = canon_path(&sidecar);
    assert!(sidecar.is_file(), "夹具前提: 边车必须真的存在");

    let guard = icacls_deny_read(&sidecar);
    // 夹具前提: deny 之后边车**仍然看得见**, 只是**读不出来** —— 这是"可区分"的关键,
    // 也是它区别于"没有边车"的地方。三条断言缺一不可: 少任何一条, 这一档就可能是在测别的。
    assert!(
        sidecar.is_file(),
        "夹具前提: 权限被拒的边车仍然必须可见(否则这一档测成了'没有边车')"
    );
    assert!(
        std::fs::metadata(&sidecar).is_ok(),
        "夹具前提: 属性查询必须仍然成功(这就是它'看得见'的含义)"
    );
    assert_eq!(
        std::fs::read(&sidecar).err().and_then(|e| e.raw_os_error()),
        Some(5),
        "夹具前提: 读必须真的撞上 ERROR_ACCESS_DENIED(5)"
    );

    let (status, v) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    assert_eq!(status, StatusCode::OK, "读被拒**不是**请求级错误: {}", v);
    assert_eq!(
        v[0]["sidecarReadable"], false,
        "权限被拒 = 读不动 ⇒ 必须 false; 只回 null 的话手机就会把那个 null 当成 \
         '电脑上没有 5 星'的证据: {}",
        v
    );
    assert!(v[0]["rating"].is_null(), "既有契约不变: 读不动仍然是 null: {}", v);
    assert_eq!(
        v[0]["sidecar"].as_str(),
        Some(want_sidecar.as_str()),
        "边车路径要如实回传(证明不是'找不到边车'): {}",
        v
    );

    // 撤掉 deny 之后必须恢复: 值读得回来, 信号消失(false 不是常驻状态)
    drop(guard);
    let (_, v) = get_decisions(app, Some(&token), &[&photo]).await;
    assert_eq!(v[0]["rating"], 5, "权限一恢复, 5 星必须读得回来: {}", v);
    assert!(
        v[0].get("sidecarReadable").is_none(),
        "恢复正常的读不许再带这个键: {}",
        v
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **最真实的那一档: 边车正被别的程序独占着(`share_mode(0)`)。**
///
/// "与 Lightroom 抢边车"是本仓库明写的**最常见**情形(`xmp.rs` 782-783), 所以这一档必须有
/// 真实夹具。用一个**不共享任何访问**的句柄按住边车, 实测结果是: `Path::is_file()` 仍然为真
/// (属性查询照常), 而 `std::fs::read` 撞上 ERROR_SHARING_VIOLATION(32) —— 也就是说这一档
/// **可区分**: 边车看得见、值读不出来 ⇒ 必须报 `false`, 绝不能被当成"电脑上没有星级"。
///
/// 句柄一放, 同一个请求必须恢复成正常读(值照旧 + 缺字段): 与既有的 busy 测试同一条
/// "可重试"纪律, 同时证明那个 `false` 不是常驻状态。
#[cfg(target_os = "windows")]
#[tokio::test]
async fn decisions_read_reports_false_while_the_sidecar_is_held_exclusively() {
    use std::os::windows::fs::OpenOptionsExt;

    let (app, token, root) = route_app("decsignalheld");
    let photo = root.join("a.jpg");
    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, false),
    )
    .await;
    assert_eq!(s["written"], 1, "夹具前提: 4 星边车要真的写出来: {}", s);
    let sidecar = root.join("a.xmp");
    let want_sidecar = canon_path(&sidecar);
    assert!(sidecar.is_file(), "夹具前提: 边车必须真的存在");

    let hold = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0) // 一个都不共享: 别人连读都读不了
        .open(&sidecar)
        .unwrap();
    // 夹具前提: 被独占的是**读**, 不是"这个文件消失了"
    assert!(sidecar.is_file(), "夹具前提: 被独占的路径必须仍然存在");
    let direct = std::fs::read(&sidecar);
    assert_eq!(
        direct.as_ref().err().and_then(|e| e.raw_os_error()),
        Some(32),
        "夹具前提: 独占句柄必须真的让 std::fs::read 撞上 ERROR_SHARING_VIOLATION(32) \
         —— 否则这一档测的是别的失败(实际: {:?})",
        direct
    );

    let (status, v) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    assert_eq!(status, StatusCode::OK, "{}", v);
    assert_eq!(
        v[0]["sidecarReadable"], false,
        "边车被独占 ⇒ 读不动 ⇒ 必须 false。只回 rating:null 的话, 手机右滑一次就会把这个 \
         4 星静默覆盖掉: {}",
        v
    );
    assert!(
        v[0]["rating"].is_null(),
        "既有契约不变: 读不出来仍然是 null(桌面端靠它保留本地值): {}",
        v
    );
    assert_eq!(
        v[0]["sidecar"].as_str(),
        Some(want_sidecar.as_str()),
        "边车必须如实回传(证明这次失败不是'找不到边车'): {}",
        v
    );

    // 松开之后必须恢复: 值读得回来, 信号也消失(false 不是常驻状态)
    drop(hold);
    let (_, v) = get_decisions(app, Some(&token), &[&photo]).await;
    assert_eq!(v[0]["rating"], 4, "句柄一放, 4 星必须读得回来: {}", v);
    assert!(
        v[0].get("sidecarReadable").is_none(),
        "恢复正常的读不许再带这个键: {}",
        v
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **最锋利的一条: 同一张照片、同一个边车路径, 只把边车内容从"合法 XMP 但没有值"换成
/// "读不动" —— 两份 200 体去掉新键之后必须完全相等。**
///
/// 这一条同时钉住"ADDITIVE": 既有的 `path`/`rating`/`label`/`sidecar` 与状态码一个字节都不许
/// 变, 唯一的区别就是那一位信号。第一段的"读到了但没有值"因此必须**缺字段**(而不是 `true`):
/// 缺字段与 true 在手机上同义, 而缺字段才是"本字段出现之前的字节"。
#[tokio::test]
async fn the_unreadable_signal_is_the_only_difference_from_a_normal_read() {
    let (app, token, root) = route_app("decsignalonly");
    let photo = root.join("a.jpg");
    let sidecar = root.join("a.xmp");

    // ① 读到了, 只是没有值
    std::fs::write(&sidecar, XMP_WITHOUT_ANY_DECISION).unwrap();
    let (s1, v1) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    let read_ok = v1[0].clone();

    // ② 同一个边车路径(同一个文件!): 内容撑过 1MB 上限 → 读不动
    let mut big = XMP_WITHOUT_ANY_DECISION.as_bytes().to_vec();
    big.resize(SIDECAR_SIZE_LIMIT + 1, b' ');
    std::fs::write(&sidecar, &big).unwrap();
    let (s2, v2) = get_decisions(app, Some(&token), &[&photo]).await;
    let unreadable = v2[0].clone();

    assert_eq!(s1, StatusCode::OK, "{}", v1);
    assert_eq!(s2, StatusCode::OK, "{}", v2);
    assert!(
        read_ok.get("sidecarReadable").is_none(),
        "① '读到了但没有值' 必须是**缺字段**: {}",
        read_ok
    );
    assert_eq!(
        unreadable["sidecarReadable"], false,
        "② '读不动' 必须是 false: {}",
        unreadable
    );

    // 两次指的是**同一个文件**, 所以下面逐字段比较才有意义
    assert_eq!(unreadable["path"], read_ok["path"], "两次是同一个请求路径");
    assert_eq!(unreadable["sidecar"], read_ok["sidecar"], "两次读的是同一个边车");
    assert!(
        unreadable["sidecar"].is_string(),
        "边车必须存在(否则这就不是'读不动'): {}",
        unreadable
    );

    let mut stripped = unreadable.clone();
    stripped
        .as_object_mut()
        .unwrap()
        .remove("sidecarReadable");
    assert_eq!(
        stripped, read_ok,
        "去掉新字段之后两份响应必须**完全相等** —— 既有的四个字段与那个 null 一个都不许动"
    );

    std::fs::remove_dir_all(&root).ok();
}

///
/// **`null`(不动) / `clearLabel`(删) / 给值(写) 三种语义必须真的分得开。**
///
/// 这三种语义**只存在于既有的 `apply_decision`** —— 端点是原样转交, 所以这条测试同时是
/// "本层没有自己拼 XMP"的证据: 任何一层自作主张地"把 null 当成 0"或"顺手把旧标签抹掉",
/// 都会在这里现形, 而用户在手机上看到的是"撤销标签后旧标签又活了"这种鬼故事。
#[tokio::test]
async fn decisions_write_is_idempotent_and_distinguishes_clear_from_untouched() {
    let (app, token, root) = route_app("decstate");
    let photo = root.join("a.jpg");

    // 起点: 4 星 + 红标
    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), Some("red"), false),
    )
    .await;
    assert_eq!(s["written"], 1, "{}", s);
    let (_, v) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    assert_eq!(v[0]["rating"], 4);
    assert_eq!(v[0]["label"], "red");

    // ① 同一个值再写一次: `changed=false` → skipped(不白写一遍, 也就不白摸一次卡)
    let (status, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["skipped"], 1, "没有变化就必须跳过: {}", s);
    assert_eq!(s["written"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);
    let (_, v) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    assert_eq!(
        v[0]["label"], "red",
        "`label: null` 是'不动标签', 不是'清掉标签' —— 旧标签不许被抹: {}",
        v
    );

    // ② `clearLabel: true` 才是"删", 而且**只**删标签
    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, true),
    )
    .await;
    assert_eq!(s["written"], 1, "删属性是一次真的变化: {}", s);
    let (_, v) = get_decisions(app.clone(), Some(&token), &[&photo]).await;
    assert!(v[0]["label"].is_null(), "clearLabel 必须真的删掉 xmp:Label: {}", v);
    assert_eq!(
        v[0]["rating"], 4,
        "一次请求只动它要动的属性 —— rating 不许被连带清掉: {}",
        v
    );

    // ③ `rating: null` = 不动星级, 只改标签(不许把星级改成 0 之类)
    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, None, Some("blue"), false),
    )
    .await;
    assert_eq!(s["written"], 1, "{}", s);
    let (_, v) = get_decisions(app, Some(&token), &[&photo]).await;
    assert_eq!(v[0]["rating"], 4, "`rating: null` 不许改星级(更不许当成 0): {}", v);
    assert_eq!(v[0]["label"], "blue", "{}", v);

    std::fs::remove_dir_all(&root).ok();
}

/// **每个调用方给的路径都要过白名单 —— 写端点也一样, 而且越界时一个字节都不许写。**
///
/// 三段(缺一段就有一个洞):
///   (1) 单条越界 → 403 `forbiddenPath`, 且共享根外**绝不出现**边车;
///   (2) 批次里混一条越界 → 整批 403, 且**合法那条也不许被写掉**。理由不是洁癖:
///       先校验再动手, 越界能在写出第一个边车之前被发现; 反过来(边校验边写)只留得下
///       一句 403, 手机无从知道前几张到底写成了没有 —— 半成功态被静默吞掉(纪律②);
///   (3) 读端点的越界路径同样 403(白名单是"能不能看"的红线, 不是"能不能改")。
#[tokio::test]
async fn decisions_refuse_paths_outside_every_share_and_write_nothing() {
    let (app, token, root) = route_app("decforbid");
    let inside = root.join("a.jpg");
    assert!(inside.is_file(), "夹具前提: 共享根里那张照片必须真的存在");

    // 越界目标必须**真实存在**: 403 与 404 的区别只有在"存在但不在共享根内"时才唯一指向白名单。
    let outside_dir = std::env::temp_dir().join(format!("ifdec_out_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::create_dir_all(&outside_dir).unwrap();
    let outside = outside_dir.join("secret.jpg");
    std::fs::write(&outside, b"secret bytes").unwrap();
    assert!(outside.is_file(), "夹具前提: 越界文件必须真的存在");
    assert!(!outside.starts_with(&root), "夹具前提: 它不许落在共享根里");

    // (1) 单条越界
    let (status, v) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&outside, Some(5), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "共享根外写边车必须 403");
    assert_code_only(&v, "forbiddenPath");
    assert!(
        !outside.with_extension("xmp").exists(),
        "绝不能在共享根外写出边车(哪怕调用方拿着正 token)"
    );
    assert!(!root.join("a.xmp").exists(), "被拒的请求不许顺手写下别的东西");

    // (2) 批次里混一条越界: 合法那条也**不许**先写掉
    let batch = serde_json::Value::Array(vec![
        decision_item(&inside, Some(4), None, false),
        decision_item(&outside, Some(5), None, false),
    ]);
    let (status, v) = put_decisions(app.clone(), Some(&token), &batch).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "批次里只要有一条越界, 整批都是 403");
    assert_code_only(&v, "forbiddenPath");
    assert!(
        !root.join("a.xmp").exists(),
        "越界必须在校验阶段就被发现 —— 合法那条也不许先写掉(半成功态无处安放)"
    );

    // (3) 读: 越界同样 403; 正对照: 共享根内的那张必须能读(否则上面可能只是"什么都拒绝")
    let (status, v) = get_decisions(app.clone(), Some(&token), &[&outside]).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "读端点的越界路径也必须 403");
    assert_code_only(&v, "forbiddenPath");
    let (status, v) = get_decisions(app, Some(&token), &[&inside]).await;
    assert_eq!(status, StatusCode::OK, "共享根内的路径必须读得到: {}", v);
    assert!(v[0]["rating"].is_null(), "还没写过 → null: {}", v);

    std::fs::remove_file(&outside).ok();
    let _ = std::fs::remove_dir_all(&outside_dir);
    std::fs::remove_dir_all(&root).ok();
}

/// **鉴权与坏请求: 写端点和读端点一样, 先过鉴权层, 再谈路径。**
///
/// 为什么 Task 6 要单独钉一遍: 既有的"逐条路径"鉴权测试**只发 GET**, 而
/// `PUT /api/v1/decisions` 是这张路由表上**第一条会改磁盘的**方法。"无 token 的写"必须
/// 自己有一条断言 —— 顺带证明鉴权**先于**白名单: 未配对的调用方拿不到 403/404, 也就无法
/// 用写端点探测磁盘上有什么(与 `auth_is_checked_before_the_path_whitelist` 同一条纪律)。
#[tokio::test]
async fn decisions_writes_need_a_token_and_reject_malformed_bodies() {
    let (app, token, root) = route_app("decput");
    let inside = root.join("a.jpg");
    assert!(inside.is_file(), "夹具前提: 共享根里那张照片必须真的存在");

    // (1) 鉴权: 请求体故意带一个共享根外的路径 —— 401 必须盖过 403/404
    let probe = std::path::Path::new(r"C:\Windows\System32\config\SAM.jpg");
    for (label, bad_token) in [
        ("完全没有 Authorization 头", None),
        ("错 token", Some("zzz")),
        ("长度差一位", Some(&token[..63])),
    ] {
        let (status, v) = put_decisions(
            app.clone(),
            bad_token,
            &decision_body(probe, Some(5), None, false),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{} 必须先被 401 挡下", label);
        assert_code_only(&v, "unauthorized");
    }
    assert!(!root.join("a.xmp").exists(), "未鉴权的写不许落盘");

    // (2) 坏请求体: 一律 400 + 恰好 `{ code: badRequest }`(由 `J<T>` 收口, 不是 axum 的纯文本)
    for (label, ct, raw) in [
        ("语法坏 JSON", Some("application/json"), r#"[{"path":"#),
        (
            "项里缺必填字段 path",
            Some("application/json"),
            r#"[{"rating":4,"label":null,"clearLabel":false}]"#,
        ),
        ("请求体不是数组", Some("application/json"), r#"{"path":"x"}"#),
        ("没有 content-type", None, r#"[{"path":"x"}]"#),
        ("content-type 是 text/plain", Some("text/plain"), r#"[{"path":"x"}]"#),
    ] {
        let res = app
            .clone()
            .oneshot(put_raw(
                "/api/v1/decisions",
                Some(&token),
                ct,
                raw.as_bytes(),
            ))
            .await
            .unwrap();
        assert_code_contract_error(res, StatusCode::BAD_REQUEST, "badRequest", label).await;
    }

    // (3) 读端点缺必填参数 → 400(与 browse/scan/thumb/preview 缺 `path` 同一档),
    //     而不是安静地回一个空列表 ——"你什么都没要求"不是一种成功。
    let (status, v) = get_decisions(app.clone(), Some(&token), &[]).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_code_only(&v, "badRequest");

    // 正对照: 合法请求必须真的能写成(否则上面两组可能只是"什么都拒绝")
    let (status, s) = put_decisions(
        app,
        Some(&token),
        &decision_body(&inside, Some(4), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["written"], 1, "{}", s);

    std::fs::remove_dir_all(&root).ok();
}

/// **批次的半成功态必须显式、逐项、可重试(规格 §5.2 纪律②)。**
///
/// 一个批次三项: 正常写 / 边车不是 XMP(`notXmp`) / 边车超过 1MB(`tooLarge`)。
/// 全部断言, 少一条就有洞:
///   · HTTP **200**: 请求本身没错, 是其中两项写不成 —— 把它压成整批 4xx 就等于把
///     "三张里写成了几张"这个信息整块丢掉;
///   · `written`/`failed` 是**逐项计数**, `failures[]` 每条带 `path` → 手机知道是哪几张;
///   · 失败项的边车**逐字节原样**(绝不静默覆盖别人的边车, 也不留半截);
///   · 修掉原因后**重发同一批**能逐项收敛("可重试"必须是真的逐项重试)。
#[tokio::test]
async fn decisions_batch_reports_each_failure_per_item_and_is_retryable() {
    let (app, token, root) = route_app("decbatch");

    let good = root.join("good.jpg");
    std::fs::write(&good, b"jpegbytes").unwrap();
    let bad = root.join("bad.jpg");
    std::fs::write(&bad, b"jpegbytes").unwrap();
    let bad_xmp = root.join("bad.xmp");
    std::fs::write(&bad_xmp, b"this is not xmp at all").unwrap();
    let big = root.join("big.jpg");
    std::fs::write(&big, b"jpegbytes").unwrap();
    let big_xmp = root.join("big.xmp");
    let big_bytes = vec![b'x'; (1024 * 1024 + 1) as usize]; // 刚好越过 XMP_SIZE_LIMIT(1MB)
    std::fs::write(&big_xmp, &big_bytes).unwrap();

    // 夹具前提: 照片与两份"坏边车"都必须真的存在且形态正确 —— 少一条, 下面的失败就会
    // 因为完全不同的原因发生(例如照片不存在 → `unknown`)。
    for p in [&good, &bad, &big] {
        assert!(p.is_file(), "夹具前提: {} 必须真的存在", p.display());
    }
    assert_eq!(std::fs::metadata(&big_xmp).unwrap().len(), 1024 * 1024 + 1);

    let batch = serde_json::Value::Array(vec![
        decision_item(&good, Some(3), None, false),
        decision_item(&bad, Some(3), None, false),
        decision_item(&big, Some(3), None, false),
    ]);
    let (status, s) = put_decisions(app.clone(), Some(&token), &batch).await;
    assert_eq!(status, StatusCode::OK, "逐项失败不该变成整批请求的错误: {}", s);
    assert_eq!(s["written"], 1, "只有 good 能写成: {}", s);
    assert_eq!(s["failed"], 2, "两项失败必须逐项计数: {}", s);
    assert_eq!(s["skipped"], 0, "{}", s);
    assert_eq!(s["degraded"], false, "{}", s);

    let failures = s["failures"].as_array().unwrap();
    assert_eq!(failures.len(), 2, "两项失败必须逐条报出来(不是一句 4xx): {}", s);
    let code_of = |want: &std::path::Path| -> Option<String> {
        failures
            .iter()
            .find(|f| f["path"].as_str() == Some(canon_path(want).as_str()))
            .and_then(|f| f["code"].as_str())
            .map(|c| c.to_string())
    };
    assert_eq!(
        code_of(&bad).as_deref(),
        Some("notXmp"),
        "不是 XMP 的既有边车 → notXmp(不许静默覆盖它): {}",
        s
    );
    assert_eq!(
        code_of(&big).as_deref(),
        Some("tooLarge"),
        "超过 1MB 上限的边车 → tooLarge: {}",
        s
    );
    for f in failures {
        // 失败项的**形状**就是桌面端既有的 `WriteFailure`(path/code/detail), 一个字段不多不少。
        assert_eq!(
            f.as_object().map(|o| o.len()),
            Some(3),
            "失败项只许有桌面端那三个字段: {}",
            f
        );
        assert!(
            f["code"].as_str().map(|c| !c.is_empty()).unwrap_or(false),
            "每条失败都必须带闭集码(手机按码本地化): {}",
            f
        );
    }

    // 绝不静默覆盖: 两份坏边车逐字节原样, 失败项一个字节都没动
    assert_eq!(std::fs::read(&bad_xmp).unwrap(), b"this is not xmp at all");
    assert_eq!(std::fs::read(&big_xmp).unwrap(), big_bytes);
    // 成功的那一项真的写成了
    let good_xmp = root.join("good.xmp");
    assert!(good_xmp.is_file(), "批次里的成功项必须真的落盘");
    assert!(
        std::fs::read_to_string(&good_xmp).unwrap().contains("xmp:Rating=\"3\""),
        "成功项的内容必须是桌面端的格式"
    );

    // ── 可重试: 修掉 notXmp 那一项的原因, 重发**同一批** ──
    std::fs::remove_file(&bad_xmp).unwrap();
    let (status, s) = put_decisions(app, Some(&token), &batch).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["written"], 1, "只补写出 bad 那张: {}", s);
    assert_eq!(s["failed"], 1, "big 仍然是 tooLarge —— 逐项重试, 不是整批重来: {}", s);
    assert_eq!(s["failures"][0]["code"], "tooLarge", "{}", s);
    assert!(
        std::fs::read_to_string(root.join("bad.xmp"))
            .unwrap()
            .contains("xmp:Rating=\"3\""),
        "重试后 bad 必须被写出来"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **"没有变化就不写"是继承来的** —— 用只读属性证明它不只是"报了 skipped"。
///
/// 做法: 先写出 rating=4, 再把边车设成**只读**, 然后打一次一模一样的写请求。
///   · 真的 `changed=false → 不写`: 连写盘都不会尝试 → `skipped=1, failed=0`;
///   · 若端点在 HTTP 层"总是写一遍": 只读边车会让它失败(rename 与退化的直写都撞
///     ERROR_ACCESS_DENIED, `classify_io` 分类成 `readOnly`) → `failed=1`。
///
/// 后半段的**对照**必不可少: 把值改成 5(真的变了), 同一个只读边车**必须**报失败 ——
/// 没有它, 前半段的"没失败"也可能只是因为"这台机器上根本没有东西会失败"。
#[tokio::test]
async fn decisions_skip_a_write_when_nothing_changed() {
    let (app, token, root) = route_app("decskip");
    let photo = root.join("a.jpg");

    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, false),
    )
    .await;
    assert_eq!(s["written"], 1, "{}", s);
    let sidecar = root.join("a.xmp");
    assert!(sidecar.is_file(), "夹具前提: 第一次写必须真的落盘");
    let before = std::fs::read_to_string(&sidecar).unwrap();

    let mut perms = std::fs::metadata(&sidecar).unwrap().permissions();
    perms.set_readonly(true);
    std::fs::set_permissions(&sidecar, perms).unwrap();
    assert!(
        std::fs::metadata(&sidecar).unwrap().permissions().readonly(),
        "夹具前提: 只读属性必须真的生效(否则下面的对照没有意义)"
    );

    // ① 值没变 → 连一次写盘都不该尝试
    let (status, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["skipped"], 1, "没有变化就不该写盘: {}", s);
    assert_eq!(s["failed"], 0, "只读边车在这里不该失败 —— 它根本没被写过: {}", s);
    assert_eq!(std::fs::read_to_string(&sidecar).unwrap(), before, "内容必须逐字节不变");

    // ② 对照: 真的改了值, 同一个只读边车**必须**报失败
    let (status, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(5), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "写不进去是**逐项**失败, 不是整批请求的错: {}", s);
    assert_eq!(s["failed"], 1, "只读边车上的真改动必须逐项报失败: {}", s);
    assert_eq!(s["written"], 0, "{}", s);
    assert_eq!(
        s["failures"][0]["code"], "readOnly",
        "只读属性必须如实报 readOnly(用户动作是去掉只读/换位置): {}",
        s
    );

    // 还原属性再清理(Windows 上带只读属性的文件删不掉)
    let mut perms = std::fs::metadata(&sidecar).unwrap().permissions();
    perms.set_readonly(false);
    std::fs::set_permissions(&sidecar, perms).unwrap();
    std::fs::remove_dir_all(&root).ok();
}

/// **"文件被占用"必须如实报 `busy`, 而且是逐项、可重试的。**
///
/// 怎么造出"被占用": 拿一个**只允许别人读**的句柄把边车按住(`share_mode(FILE_SHARE_READ)`)。
/// 读取照常(所以这不是"读不出来"), 而 `atomic_write` 的 rename 与退化的直写都会撞上
/// ERROR_SHARING_VIOLATION(32) —— 那正是 `xmp.rs::classify_io` 映射成 `Busy` 的那一档。
/// 用户动作因此很明确: 等那边松开再重试(M0′ 里 Lightroom 正打开边车是最常见的场景)。
#[cfg(target_os = "windows")]
#[tokio::test]
async fn decisions_report_a_sidecar_held_by_another_handle_as_busy() {
    use std::os::windows::fs::OpenOptionsExt;

    let (app, token, root) = route_app("decbusy");
    let photo = root.join("a.jpg");

    let (_, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(4), None, false),
    )
    .await;
    assert_eq!(s["written"], 1, "{}", s);
    let sidecar = root.join("a.xmp");
    assert!(sidecar.is_file(), "夹具前提: 边车必须真的存在");

    let hold = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ: 别人只能读
        .open(&sidecar)
        .unwrap();
    // 被占的是**句柄**而不是"这个文件读不出来了": 按住的同时读内容必须照常
    assert!(sidecar.is_file(), "夹具前提: 被占用的路径仍然存在");
    assert!(
        std::fs::read_to_string(&sidecar).unwrap().contains("xmp:Rating=\"4\""),
        "夹具前提: 被占用的边车必须仍然读得出来(否则报的不是 busy 而是读失败)"
    );

    let (status, s) = put_decisions(
        app.clone(),
        Some(&token),
        &decision_body(&photo, Some(5), None, false),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "占用是逐项失败, 不是整批请求的错: {}", s);
    assert_eq!(s["failed"], 1, "被占用的边车必须逐项报失败: {}", s);
    assert_eq!(s["written"], 0, "{}", s);
    assert_eq!(s["failures"][0]["code"], "busy", "占用必须如实报 busy: {}", s);
    assert_eq!(
        s["failures"][0]["path"].as_str().unwrap(),
        canon_path(&photo),
        "失败项必须带上是**哪一张**(手机按 path 标记待重试): {}",
        s
    );
    assert!(
        std::fs::read_to_string(&sidecar).unwrap().contains("xmp:Rating=\"4\""),
        "失败的写不许留下半截内容"
    );

    // 可重试: 句柄一放, 同一个请求必须成功, 而且值真的变了
    drop(hold);
    let (_, s) = put_decisions(
        app,
        Some(&token),
        &decision_body(&photo, Some(5), None, false),
    )
    .await;
    assert_eq!(s["written"], 1, "占用解除后重试必须成功: {}", s);
    assert!(
        std::fs::read_to_string(&sidecar).unwrap().contains("xmp:Rating=\"5\""),
        "重试必须真的把新值写进去"
    );

    std::fs::remove_dir_all(&root).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// Task 7: 移动端点(照片 + 同名边车)
//
// 与上面 Task 6 同一套写法: 每一条都从**真 HTTP 请求**出发, 断言落在**磁盘上真实的文件与
// 字节**以及**逐项结果**上 —— 不看任何内部函数。三条纪律(规格 §5.2)在移动这一侧的落点:
//   ① 绝不静默覆盖 —— 目标已存在 → 逐项 `conflict`, 且目标逐字节不变、源一步不动;
//   ② 半成功态显式化 —— 照片动了边车没动 → 逐项 `halfSuccess`, 且**边车留在原地**
//      (评分与新路径脱钩这件事不许静默);
//   ③ 未同步 ≠ 已同步 —— 没搬成的项在 `items` 里如实报出来, 逐项可重试。
//
// **两侧都是安全红线, 而且目标侧更危险**: 源在共享根外 → 403(否则配对手机能搬走任意文件);
// 目标在共享根外**也** → 403 —— 少了后一条, 拿着正 token 的手机就能把用户的文件搬到任意
// 可写的位置(桌面端的 asset scope 只约束 WebView, 约束不到服务端进程)。
//
// 夹具纪律(本仓库吃过一次亏): 每个夹具文件都用 `write_file` 建出来并断言 `is_file()`,
// 临时共享根一律走 `route_root`(它自己断言"真的建出来了且可 canonicalize")。
// ════════════════════════════════════════════════════════════════════════════

/// 造一个**真存在**的文件, 并当场断言它真的在磁盘上。
fn write_file(p: &std::path::Path, bytes: &[u8]) {
    std::fs::write(p, bytes).unwrap();
    assert!(p.is_file(), "夹具前提: {} 必须真的存在", p.display());
}

/// 一条移动请求体(字段名与 M3′ 手机端的 `MoveReqDto` 逐字一致: `paths` / `destDir`)。
fn move_body(paths: &[&std::path::Path], dest_dir: &std::path::Path) -> serde_json::Value {
    serde_json::json!({
        "paths": paths
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect::<Vec<String>>(),
        "destDir": dest_dir.to_string_lossy(),
    })
}

/// 任意 `POST`(坏请求体也走它)。`content_type = None` = 一个 `content-type` 都不发。
fn post_raw(
    uri: &str,
    token: Option<&str>,
    content_type: Option<&str>,
    body: &[u8],
) -> Request<Body> {
    let mut b = Request::builder().method("POST").uri(uri);
    if let Some(t) = token {
        b = b.header("Authorization", format!("Bearer {}", t));
    }
    if let Some(ct) = content_type {
        b = b.header("content-type", ct);
    }
    b.body(Body::from(body.to_vec())).unwrap()
}

/// 打一次移动请求, 回 (状态码, JSON 体)。响应体不是 JSON 时 `json_of` 直接 panic。
async fn post_move(
    app: axum::Router,
    token: Option<&str>,
    body: &serde_json::Value,
) -> (StatusCode, serde_json::Value) {
    let res = app
        .oneshot(post_raw(
            "/api/v1/move",
            token,
            Some("application/json"),
            &serde_json::to_vec(body).unwrap(),
        ))
        .await
        .unwrap();
    let status = res.status();
    (status, json_of(res).await)
}

/// 共享根内的"源目录 + 目标目录"一对。
fn move_dirs(
    root: &std::path::Path,
    tag: &str,
) -> (std::path::PathBuf, std::path::PathBuf) {
    let src = root.join(format!("src_{}", tag));
    let dst = root.join(format!("dst_{}", tag));
    std::fs::create_dir_all(&src).unwrap();
    std::fs::create_dir_all(&dst).unwrap();
    assert!(src.is_dir() && dst.is_dir(), "夹具前提: 源/目标目录都要真的建出来");
    (src, dst)
}

/// 一个共享根外的**真**目录(里面没有别的东西)。
///
/// 越界必须用**真实存在**的路径: 「存在但不在共享根内」才是唯一指向白名单的 403 ——
/// 拿一个不存在的路径, 403/404 都可能只是 `canonicalize` 失败的另一种表现。
fn outside_dir(tag: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("ifmove_out_{}_{}", tag, std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    assert!(d.is_dir(), "夹具前提: 共享根外的目录必须真的建出来");
    d
}

/// **移动必须进 `PROTECTED_PATHS`。**
///
/// 这条看着像同义反复, 其实钉着一个**会静默发生的漏**: 上面[鉴权面]与[提取器契约]那几条
/// 测试都是**按 `PROTECTED_PATHS` 逐条枚举**的 —— 漏掉一条不会报错, 只会少覆盖一条。
/// 鉴权本身**不**依赖这张清单(中间件罩住整张路由表, 所以清单里漏了 move 时
/// "无 token → 401" 依然成立), 也就是说这个洞只由这一句盯着。
#[tokio::test]
async fn move_is_registered_in_the_protected_paths_list() {
    assert!(
        PROTECTED_PATHS.contains(&"/api/v1/move"),
        "移动端点必须在 PROTECTED_PATHS 里, 否则按清单逐条枚举的测试会静默漏掉它: {:?}",
        PROTECTED_PATHS
    );
}

/// **鉴权与坏请求: 移动是唯一会搬动用户文件的方法, 所以"无 token 的移动"必须自己有一条断言。**
///
/// 三段:
///   (1) 无/错 token → 401 `unauthorized`, 且**磁盘一个字节都没变**。请求体里故意放一个共享根
///       外的路径: 未配对时必须先被 401 挡下(而不是 403/404) —— 否则未配对的调用方能拿移动
///       端点探测磁盘上有什么(与 `auth_is_checked_before_the_path_whitelist` 同一条纪律);
///   (2) 坏请求体 → 400 + 恰好 `{ code: badRequest }`(`J<T>` 收口)。**这一段的牙齿是实测出来的**
///       (变异验证: 把处理器换回 axum 原生的 `Json<T>`): 那两类拒绝会变成 **415**(没给
///       `content-type`)与 **422**(缺必填字段) —— 都不是 §5.3 给"请求本身不合法"的那一档 400。
///       尤其 422: 最外层的兜底层会按状态码把它改写成 `{code:badRequest}`, 于是**形状对了、状态还错**
///       —— 只看响应体的断言抓不住它, 必须连状态码一起断言;
///   (3) 空 `paths` → 400(与 `decisions` 缺 `paths` 同档: "你什么都没要求"不是一种成功)。
///
/// 最后一定要有正对照 —— 否则上面那些"拒绝"全都可以由一句"什么都拒绝"满足。
#[tokio::test]
async fn move_needs_a_token_and_rejects_malformed_bodies_without_touching_the_disk() {
    let (app, token, root) = route_app("moveauth");
    let (src, dst) = move_dirs(&root, "auth");
    let photo = src.join("a.jpg");
    write_file(&photo, b"photo-bytes");
    let sidecar = src.join("a.xmp");
    write_file(&sidecar, b"<x:xmpmeta rating=\"4\"/>");

    // (1) 鉴权先于白名单
    let probe = std::path::Path::new(r"C:\Windows\System32\config\SAM.jpg");
    let body = move_body(&[probe], &dst);
    for (label, bad_token) in [
        ("完全没有 Authorization 头", None),
        ("错 token", Some("zzz")),
        ("长度差一位", Some(&token[..63])),
    ] {
        let (status, v) = post_move(app.clone(), bad_token, &body).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{} 必须先被 401 挡下", label);
        assert_code_only(&v, "unauthorized");
    }
    assert!(
        photo.is_file() && sidecar.is_file(),
        "未鉴权的请求不许动磁盘(照片与边车都必须在原地)"
    );
    assert_eq!(
        std::fs::read_dir(&dst).unwrap().count(),
        0,
        "目标目录必须还是空的"
    );

    // (2) 坏请求体
    for (label, ct, raw) in [
        ("语法坏 JSON", Some("application/json"), r#"{"paths":"#),
        ("缺 destDir", Some("application/json"), r#"{"paths":["x"]}"#),
        ("缺 paths", Some("application/json"), r#"{"destDir":"x"}"#),
        (
            "paths 不是数组",
            Some("application/json"),
            r#"{"paths":"x","destDir":"x"}"#,
        ),
        ("没有 content-type", None, r#"{"paths":[],"destDir":"x"}"#),
        (
            "content-type 是 text/plain",
            Some("text/plain"),
            r#"{"paths":[],"destDir":"x"}"#,
        ),
    ] {
        let res = app
            .clone()
            .oneshot(post_raw("/api/v1/move", Some(&token), ct, raw.as_bytes()))
            .await
            .unwrap();
        assert_code_contract_error(res, StatusCode::BAD_REQUEST, "badRequest", label).await;
    }

    // (3) 空批次
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[], &dst)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "空 paths 必须是 400: {}", v);
    assert_code_only(&v, "badRequest");

    // 正对照: 一条合法请求必须真的搬成(照片**和边车**)
    let (status, s) = post_move(app, Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 1, "{}", s);
    assert!(
        dst.join("a.jpg").is_file() && dst.join("a.xmp").is_file(),
        "正对照必须真的把照片和边车都搬过去: {}",
        s
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **源在共享根外 → 403, 而且一个文件都不许被动(整批拒绝)。**
///
/// 两段, 缺一段就有一个洞:
///   (1) 单条越界: 403 `forbiddenPath`, 越界那张照片**原地不动**(更不许被搬进共享根里来);
///   (2) 批次里混一条越界: **整批 403, 合法那条也不许先被搬走**。这一段是"边校验边搬"
///       (write-as-you-validate)的变异靶子: 那种实现会先把合法的那张搬走, 于是半成功态
///       只剩一句 403 可以报 —— 手机无从知道前几张到底搬走了没有(纪律②被静默吞掉)。
///
/// 最后是正对照: 去掉越界那条, 同一批的合法项必须真的搬成。
#[tokio::test]
async fn move_refuses_a_source_outside_every_share_and_moves_nothing() {
    let (app, token, root) = route_app("movesrcforbid");
    let (src, dst) = move_dirs(&root, "srcforbid");
    let inside = src.join("a.jpg");
    write_file(&inside, b"inside-bytes");
    let inside_xmp = src.join("a.xmp");
    write_file(&inside_xmp, b"<x:xmpmeta/>");

    let out_dir = outside_dir("src");
    let outside = out_dir.join("secret.jpg");
    write_file(&outside, b"secret bytes");
    assert!(
        !outside.starts_with(&root),
        "夹具前提: 越界那张照片不许落在共享根里({} vs {})",
        outside.display(),
        root.display()
    );

    // (1) 单条越界
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&outside], &dst)).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "源在共享根外必须 403: {}", v);
    assert_code_only(&v, "forbiddenPath");
    assert!(outside.is_file(), "被拒的移动不许动越界的源文件");
    assert_eq!(
        std::fs::read_dir(&dst).unwrap().count(),
        0,
        "被拒的请求不许往目标目录里放任何东西"
    );

    // (2) 批次里混一条越界
    let (status, v) = post_move(
        app.clone(),
        Some(&token),
        &move_body(&[&inside, &outside], &dst),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "批次里只要有一条越界, 整批都是 403");
    assert_code_only(&v, "forbiddenPath");
    assert!(
        inside.is_file() && inside_xmp.is_file(),
        "越界必须在校验阶段就被发现 —— 合法那条也不许先搬走(半成功态无处安放)"
    );
    assert_eq!(
        std::fs::read_dir(&dst).unwrap().count(),
        0,
        "整批被拒时目标目录必须是空的"
    );

    // (3) 正对照
    let (status, s) = post_move(app, Some(&token), &move_body(&[&inside], &dst)).await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 1, "{}", s);
    assert!(dst.join("a.jpg").is_file() && dst.join("a.xmp").is_file());

    let _ = std::fs::remove_dir_all(&out_dir);
    std::fs::remove_dir_all(&root).ok();
}

/// **目标在共享根外 → 403**(本任务里更危险的那个方向)。
///
/// 少了这一条, 拿着正 token 的手机就能把用户的照片搬到**任意可写位置** —— 包括共享根外,
/// 越搬越远, 而且桌面端的 asset scope 管不到服务端进程。两种写法都要挡住:
///   · 直接指一个共享根外的真实目录;
///   · 从共享根内出发、用 `..` 逃逸(canonicalize 之后落在根外) —— 夹具自己先证明这条路径
///     canonicalize 之后**真的**在根外, 否则下面测的是别的东西。
///
/// 每一段都断言「源原地不动 + 根外那个目录里没多出任何文件」, 最后是共享根内的正对照。
#[tokio::test]
async fn move_refuses_a_destination_outside_every_share_and_moves_nothing() {
    let (app, token, root) = route_app("movedstforbid");
    let (src, _dst) = move_dirs(&root, "dstforbid");
    let photo = src.join("a.jpg");
    write_file(&photo, b"photo-bytes");
    let sidecar = src.join("a.xmp");
    write_file(&sidecar, b"<x:xmpmeta/>");

    let out_dir = outside_dir("dst");
    let out_photo = out_dir.join("existing.jpg");
    write_file(&out_photo, b"untouchable");

    // `..` 逃逸: 共享根内出发, canonicalize 后是共享根外的那个目录。
    let escape = root
        .join("sub")
        .join("..")
        .join("..")
        .join(out_dir.file_name().unwrap());
    assert_eq!(
        escape.canonicalize().unwrap(),
        out_dir.canonicalize().unwrap(),
        "夹具前提: 这条 `..` 路径必须真的指向共享根外那个目录(否则这条用例测的是别的东西)"
    );
    assert!(
        !escape.canonicalize().unwrap().starts_with(root.canonicalize().unwrap()),
        "夹具前提: `..` 逃逸的目标必须真的在共享根之外"
    );

    for (label, dest) in [
        ("共享根外的真实目录", out_dir.as_path()),
        ("`..` 逃逸(根内出发, 规范后落在根外)", escape.as_path()),
    ] {
        let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&photo], dest)).await;
        assert_eq!(
            status,
            StatusCode::FORBIDDEN,
            "{} 作为目标必须 403(这是更危险的方向)",
            label
        );
        assert_code_only(&v, "forbiddenPath");
        assert!(photo.is_file() && sidecar.is_file(), "{}: 被拒的移动不许动源", label);
        assert!(out_photo.is_file(), "{}: 根外那张照片更不许被动", label);
        assert_eq!(
            std::fs::read_dir(&out_dir).unwrap().count(),
            1,
            "{}: 共享根外那个目录里不许凭空多出一个文件",
            label
        );
    }

    // 正对照: 同一个源, 目标换成**共享根内**的目录 → 必须真的搬成
    let dst = root.join("dst_ok");
    std::fs::create_dir_all(&dst).unwrap();
    let (status, s) = post_move(app, Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 1, "{}", s);
    assert!(dst.join("a.jpg").is_file());

    let _ = std::fs::remove_dir_all(&out_dir);
    std::fs::remove_dir_all(&root).ok();
}

/// **目标侧与源侧"这根本不是一个能搬的东西"的几档**, 以及"校验的是目标**目录**"的直接后果。
///
///   · 目标目录不存在 → `notFound` —— 手机只能在**已有**文件夹里挑("手机端不支持新建文件夹"
///     是刻意的), 用户动作是"刷新目录", 与 `ensure_within` 自己给的那一档一致;
///   · 目标是个**文件** → `notFound`(共享根内的目录树与磁盘不一致, 同样是"刷新目录");
///   · 源不存在 → `notFound`(整批: 与"先全量校验再动手"是同一条纪律);
///   · 源是个**目录** → `badRequest`: 目录也能 `rename` 成功(整棵子树跟着走), 但那就不是
///     "照片 + 同名边车"的逐项语义了, 重名/半成功全会被那棵子树吞掉; 手机只送 `/scan`
///     出来的文件, 所以这只可能来自客户端 bug。
///
/// **这一组同时是"别把校验改成针对待创建的目标文件"的靶子**: 那么改, 第一条会变成
/// **每一次**移动都 404, 这条测试立刻红。
#[tokio::test]
async fn move_rejects_a_destination_that_is_not_an_existing_folder_and_a_source_that_is_not_a_file(
) {
    let (app, token, root) = route_app("movebad");
    let (src, dst) = move_dirs(&root, "bad");
    let photo = src.join("a.jpg");
    write_file(&photo, b"photo-bytes");
    let sidecar = src.join("a.xmp");
    write_file(&sidecar, b"<x:xmpmeta/>");

    // (1) 目标目录不存在(但它在共享根内 —— 否则下面这条会因为越界而不是因为不存在)
    let ghost = root.join("ghost_folder");
    assert!(!ghost.exists(), "夹具前提: 这个目录必须真的不存在");
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&photo], &ghost)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "不存在的目标目录必须 404: {}", v);
    assert_code_only(&v, "notFound");

    // (2) 目标是个文件(route_root 在共享根里放了 note.txt)
    let not_a_dir = root.join("note.txt");
    assert!(not_a_dir.is_file(), "夹具前提: note.txt 必须真的存在且是文件");
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&photo], &not_a_dir)).await;
    assert_eq!(status, StatusCode::NOT_FOUND, "目标是文件必须 404: {}", v);
    assert_code_only(&v, "notFound");

    // (3) 源不存在
    let ghost_photo = src.join("ghost.jpg");
    assert!(!ghost_photo.exists(), "夹具前提: 这张照片必须真的不存在");
    let (status, v) = post_move(
        app.clone(),
        Some(&token),
        &move_body(&[&ghost_photo], &dst),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "不存在的源必须 404: {}", v);
    assert_code_only(&v, "notFound");

    // (4) 源是个目录
    let a_dir = root.join("sub");
    assert!(a_dir.is_dir(), "夹具前提: sub 必须真的存在且是目录");
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&a_dir], &dst)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "源是目录必须 400: {}", v);
    assert_code_only(&v, "badRequest");

    // 上面四段都不许动磁盘
    assert!(photo.is_file() && sidecar.is_file(), "被拒的请求不许动源");
    assert!(a_dir.is_dir(), "被拒的目录源必须原地不动");
    assert_eq!(
        std::fs::read_dir(&dst).unwrap().count(),
        0,
        "被拒的请求不许往目标目录里放任何东西"
    );

    // 正对照
    let (status, s) = post_move(app, Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 1, "{}", s);

    std::fs::remove_dir_all(&root).ok();
}

/// **主线: 照片和它的同名边车一起到新位置 —— 断言全部落在磁盘上真实的文件与字节上。**
///
/// 三种夹具都要有, 少一种就漏一种命名习惯或一个分支:
///   · `IMG_1.ARW` + `IMG_1.xmp` —— RAW 约定(也是桌面端**写**的那一份, `xmp.rs:681`);
///   · `b.jpg` + `b.jpg.xmp`     —— Lightroom 对非 RAW 的写法(`{文件名}.xmp`);
///   · `c.jpg` 没有边车          —— 普通移动必须照常成功, 不许因为"没找到边车"变成半成功。
///
/// 目标目录名用**中文**(`精修`): 真实用户那里是常态, 而这条路径经过的是 JSON 请求体
/// (不是查询串) —— 编码方式完全不同, 值得钉一次。
///
/// `items[].src` 必须是**规范化后的整条路径** —— 手机靠它把结果对回网格里的那张照片。
/// 源路径的规范化值必须在请求**之前**算出来: 搬完它就不存在了。
#[tokio::test]
async fn move_takes_the_photo_and_its_sidecar_to_the_new_folder() {
    let (app, token, root) = route_app("moveok");
    let src = root.join("src_ok");
    std::fs::create_dir_all(&src).unwrap();
    let dst = root.join("精修");
    std::fs::create_dir_all(&dst).unwrap();

    let raw = src.join("IMG_1.ARW");
    write_file(&raw, b"raw-bytes");
    write_file(&src.join("IMG_1.xmp"), b"<x:xmpmeta rating=\"4\"/>");

    let jpg = src.join("b.jpg");
    write_file(&jpg, b"jpeg-bytes");
    write_file(&src.join("b.jpg.xmp"), b"<x:xmpmeta label=\"Red\"/>");

    let plain = src.join("c.jpg");
    write_file(&plain, b"plain-bytes");

    // 期望值在搬之前算好(搬完源就没了, `canon_path` 会 panic)
    let raw_canon = canon_path(&raw);
    let dst_canon = dst.canonicalize().unwrap();

    let (status, s) = post_move(
        app,
        Some(&token),
        &move_body(&[&raw, &jpg, &plain], &dst),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 3, "三张都必须搬成: {}", s);
    assert_eq!(s["halfSuccess"], 0, "{}", s);
    assert_eq!(s["conflict"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);

    let items = s["items"].as_array().expect("items 必须是数组");
    assert_eq!(items.len(), 3, "{}", s);
    assert_eq!(
        items[0]["src"].as_str().unwrap(),
        raw_canon,
        "逐项结果的 src 必须是规范化后的整条路径(手机按它对回照片): {}",
        s
    );
    assert_eq!(items[0]["status"], "moved", "{}", s);
    let want_dest = dst_canon.join("IMG_1.ARW").to_string_lossy().to_string();
    assert_eq!(
        items[0]["dest"].as_str().unwrap(),
        want_dest.as_str(),
        "逐项结果的 dest 必须是规范化后的目标路径: {}",
        s
    );
    assert!(items[0]["detail"].is_null(), "成功不需要解释: {}", s);

    // ── 磁盘上的真相: 每张照片、每份边车都在新位置, 且旧位置一份都不剩 ──
    for (photo, sidecar) in [
        ("IMG_1.ARW", "IMG_1.xmp"),
        ("b.jpg", "b.jpg.xmp"),
        ("c.jpg", ""),
    ] {
        assert!(dst.join(photo).is_file(), "{} 必须在新位置", photo);
        assert!(!src.join(photo).exists(), "{} 不许在旧位置残留", photo);
        if !sidecar.is_empty() {
            assert!(dst.join(sidecar).is_file(), "**边车 {} 必须跟着走**", sidecar);
            assert!(!src.join(sidecar).exists(), "边车 {} 不许在旧位置残留", sidecar);
        }
    }
    // 边车必须**逐字节**原样搬过去(评分数值不能在搬运里被重写)
    assert_eq!(
        std::fs::read_to_string(dst.join("IMG_1.xmp")).unwrap(),
        "<x:xmpmeta rating=\"4\"/>"
    );
    assert_eq!(
        std::fs::read_to_string(dst.join("b.jpg.xmp")).unwrap(),
        "<x:xmpmeta label=\"Red\"/>"
    );
    assert_eq!(std::fs::read(dst.join("IMG_1.ARW")).unwrap(), b"raw-bytes");
    assert_eq!(
        std::fs::read_dir(&src).unwrap().count(),
        0,
        "源目录必须空了 —— 少了这一句, 「照片搬走了但边车留在原地」也能让上面全绿"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **绝不静默覆盖: 目标已存在 → 逐项 `conflict`, 而且目标、源、边车三样全都不许变。**
///
/// 这是从 `importer.rs` 继承来的既有纪律(规格 §5.2 写死了它)。断言分成三层:
///   · **逐项结果**: HTTP 200(请求本身没错, 是这一项搬不成) + `conflict=1` + `moved=0`,
///     `items[0].status == "conflict"`, 而且给出一句用户读得懂的原因(M3′ 的结果面板直接
///     显示它, 所以这里钉住"未覆盖"这个关键信息);
///   · **目标文件逐字节不变** —— 这一条才是"绝不覆盖"的真身;
///   · **源与它的边车原地不动**, 且**边车也不许被单独搬过去**(照片还在旧位置, 评分必须
///     跟着旧位置; 只搬边车 = 把评分安到一个不在那儿的位置上)。
#[tokio::test]
async fn move_never_overwrites_an_existing_target_and_reports_it_per_item() {
    let (app, token, root) = route_app("moveclash");
    let (src, dst) = move_dirs(&root, "clash");
    let photo = src.join("a.jpg");
    write_file(&photo, b"new-photo-bytes");
    let sidecar = src.join("a.xmp");
    write_file(&sidecar, b"<x:xmpmeta rating=\"5\"/>");
    let target = dst.join("a.jpg");
    write_file(&target, b"existing-photo-bytes");

    let photo_canon = canon_path(&photo);
    let (status, s) = post_move(app, Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "冲突是**逐项**结果, 不是整批请求的错: {}", s);
    assert_eq!(s["moved"], 0, "{}", s);
    assert_eq!(s["conflict"], 1, "目标已存在必须报冲突: {}", s);
    assert_eq!(s["halfSuccess"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);

    let item = &s["items"][0];
    assert_eq!(item["status"], "conflict", "{}", s);
    assert_eq!(item["src"].as_str().unwrap(), photo_canon, "{}", s);
    assert_eq!(
        item["dest"].as_str().unwrap(),
        canon_path(&target),
        "冲突时也要如实报出**它想去哪**(用户据此改名后再试): {}",
        s
    );
    let detail = item["detail"].as_str().unwrap_or("");
    assert!(
        detail.contains("未覆盖"),
        "冲突的原因必须说清「没有覆盖」—— 手机的结果面板直接显示这句话: {}",
        s
    );

    // 绝对不许覆盖, 而且源与边车一步不动
    assert_eq!(
        std::fs::read(&target).unwrap(),
        b"existing-photo-bytes",
        "目标文件必须逐字节不变"
    );
    assert!(photo.is_file(), "冲突时源必须原地不动");
    assert_eq!(std::fs::read(&photo).unwrap(), b"new-photo-bytes");
    assert!(sidecar.is_file(), "冲突时边车也不许动");
    assert!(
        !dst.join("a.xmp").exists(),
        "冲突是**整体**失败 —— 不许只把边车搬过去(那会把评分安到一个不在那儿的位置上)"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **半成功: 照片走了、边车没跟上 —— 必须显式报出来, 而且边车留在原地。**
///
/// 造法(与 `mover` 的单测同一个思路): 目标位置先放一个**与边车同名的目录**, `rename` 到
/// 它上面必然失败。这是本任务最要紧的一条 —— 评分与照片**脱钩**了, 如果没人说, 用户在手机上
/// 以为一切正常, 到电脑上才发现评分丢了(纪律③"未同步 ≠ 已同步")。
///
/// 这一条同时钉住一条**实测出来的接口事实**(不是猜的, 是本文件里先写错过一次才发现):
/// 半成功之后那张照片已经**不在原位置**了, 所以"把同一个请求原样再发一遍"**不可能**把边车补上 ——
/// `ensure_within` 会先给 `notFound`。能补救的请求是**把留在原地的边车本身当作 `src`**:
///   · 它确实还存在(它正是"没跟走"的那一个), 所以白名单、存在性、`is_file` 三关都过;
///   · 移动它不需要任何新字段, 也**不会**把评分安到别人头上 —— 我们只搬调用方点名的那一个文件
///     (这一点很重要: 另一种"看到 src 不存在、但 dest 有同名照片就把边车贴上去"的实现,
///     会在用户删掉一张照片后把它的旧评分贴到另一张同名照片上, 那是静默的错误数据);
///   · 那份边车**叫什么由服务端直接给**: 响应里的 `pendingSidecars` 就是"还没搬走的边车"
///     的路径数组。手机端既不必推导命名规则(`{stem}.xmp` / `{name}.xmp`, `xmp.rs:681`
///     —— 推导正是规格 §3.2 纪律①禁止的事), 也不必去解析 `detail` 里那句中文(§5.3 的 i18n
///     纪律禁止把本地化文案当协议)。本测试第 (3) 段就**照用**这个字段, 不再自己拼名字。
///
/// 三段连起来就是"半成功 → 用户清掉障碍 → 整个流程收敛": 照片与评分最后都在新位置, 源目录空了。
#[tokio::test]
async fn move_reports_a_half_success_when_the_sidecar_cannot_follow() {
    let (app, token, root) = route_app("movehalf");
    let (src, dst) = move_dirs(&root, "half");
    let photo = src.join("half.jpg");
    write_file(&photo, b"photo-bytes");
    let sidecar = src.join("half.xmp");
    write_file(&sidecar, b"<x:xmpmeta rating=\"5\"/>");
    let blocker = dst.join("half.xmp");
    std::fs::create_dir_all(&blocker).unwrap();
    assert!(
        blocker.is_dir(),
        "夹具前提: 挡路的必须真的是个目录(`rename` 顶掉一个文件是能做到的, 顶掉目录不行)"
    );

    // ── (1) 半成功必须逐项、显式地报出来 ──
    let photo_canon = canon_path(&photo);
    let (status, s) = post_move(app.clone(), Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "半成功是**逐项**结果, 不是整批请求的错: {}", s);
    assert_eq!(s["moved"], 0, "边车没跟上就不许报成完全成功: {}", s);
    assert_eq!(s["halfSuccess"], 1, "半成功必须如实报出来: {}", s);
    assert_eq!(s["conflict"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);
    assert_eq!(s["items"][0]["status"], "halfSuccess", "{}", s);
    assert_eq!(s["items"][0]["src"].as_str().unwrap(), photo_canon, "{}", s);
    let detail = s["items"][0]["detail"].as_str().unwrap_or("");
    assert!(
        detail.contains("边车"),
        "半成功必须点名是**边车**没跟上(用户才知道要处理什么): {}",
        s
    );
    // 机器可读的那一份: 就是留在原地的那条**源侧**路径, 一个字符不用手机去推。
    let pending: Vec<String> = s["items"][0]["pendingSidecars"]
        .as_array()
        .unwrap_or_else(|| panic!("pendingSidecars 必须是数组(不是 null、不是缺字段): {}", s))
        .iter()
        .map(|p| p.as_str().expect("pendingSidecars 的每一项都必须是字符串").to_string())
        .collect();
    assert_eq!(
        pending,
        vec![canon_path(&sidecar)],
        "待补边车必须**规范地**列出留在原地的那一份: {}",
        s
    );

    // 磁盘上的真相: 照片在新位置, 边车**留在旧位置**(评分没被静默丢掉, 也没被覆盖)
    assert!(dst.join("half.jpg").is_file(), "照片应已移动");
    assert!(sidecar.is_file(), "边车必须留在原地 —— 它不能凭空消失");
    assert_eq!(
        std::fs::read(&sidecar).unwrap(),
        b"<x:xmpmeta rating=\"5\"/>",
        "留在原地的边车必须逐字节原样"
    );
    assert!(!dst.join("half.xmp").is_file(), "挡路的那个目录不许被顶掉");

    // ── (2) 把**同一个照片路径**原样重发 → `notFound` ──
    //     这不是实现缺陷, 而是"先移照片"这条纪律的直接后果, 也是任何"把整批原样重发"的
    //     客户端必须知道的事: 半成功项的照片路径已经死了。
    let (status, v) = post_move(app.clone(), Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "半成功项的照片已经不在原位置 —— 重发同一个照片路径必须是 notFound: {}",
        v
    );
    assert_code_only(&v, "notFound");

    // ── (3) 用户清掉障碍之后, 真正能补救的请求: 把留在原地的**边车本身**当 src ──
    //     路径**逐字取自** `pendingSidecars`(上面已断言它就是那份边车), 不在这里推导命名规则。
    std::fs::remove_dir(&blocker).unwrap();
    let pending_src = std::path::PathBuf::from(&pending[0]);
    let (status, s) = post_move(app.clone(), Some(&token), &move_body(&[&pending_src], &dst)).await;
    assert_eq!(status, StatusCode::OK, "把留在原地的边车当 src 搬过去必须成功: {}", s);
    assert_eq!(s["moved"], 1, "{}", s);
    assert!(dst.join("half.xmp").is_file(), "边车这次必须真的到新位置");
    assert_eq!(
        std::fs::read_to_string(dst.join("half.xmp")).unwrap(),
        "<x:xmpmeta rating=\"5\"/>",
        "补救搬过去的边车必须逐字节原样"
    );
    assert!(!sidecar.exists(), "旧位置不该再有边车");

    // 收敛: 照片与评分都在新位置, 源目录空了
    assert!(dst.join("half.jpg").is_file(), "照片仍在新位置");
    assert_eq!(
        std::fs::read_dir(&src).unwrap().count(),
        0,
        "补救之后源目录必须空了(照片与边车都走了)"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **半成功项的"重试通道"必须机器可读, 而且照着重发真的收敛。**
///
/// 上一条钉住了"能补救的请求 = 把留在原地的边车当 `src`"; 这一条补完协议那一半: **那份边车
/// 叫什么由服务端说**, 手机一个字符都不推。规格 §3.2 纪律①禁止手机猜路径/命名规则, §5.3 的
/// i18n 纪律禁止把 `detail` 里的本地化文案当协议 —— 所以服务端在 `pendingSidecars` 里直接给出
/// 路径数组, 手机的"重试全部"就是**原样回灌**:
///
/// ```text
/// POST /api/v1/move  { "paths": item.pendingSidecars, "destDir": parent(item.dest) }
/// ```
///
/// 本测试逐字照做: `paths` 直接取响应里的数组, `destDir` 直接取该项 `dest` 的父目录,
/// 不加新端点、不加新字段、不做任何推导。
///
/// 同时钉住"两种命名习惯并存"时**每一份候选都被尝试**: 只挡第一份(`{stem}.xmp`), 第二份
/// (`{name}.xmp`) 必须仍然跟着照片走 —— 早退(第一次失败就 return)会把第二份永远留在旧位置,
/// 而照片已经走了, **没有任何未来调用**能把那份评分补上。
#[tokio::test]
async fn move_half_success_retry_via_pending_sidecars_converges_without_deriving_the_name() {
    let (app, token, root) = route_app("movepending");
    let (src, dst) = move_dirs(&root, "pending");
    let photo = src.join("p.jpg");
    write_file(&photo, b"photo-bytes");
    let stem_sidecar = src.join("p.xmp");
    write_file(&stem_sidecar, b"<x:xmpmeta rating=\"5\"/>");
    let name_sidecar = src.join("p.jpg.xmp");
    write_file(&name_sidecar, b"<x:xmpmeta rating=\"4\"/>");
    // 只挡**第一份**候选: 目标位置放一个同名目录(`rename` 顶不掉目录)。
    std::fs::create_dir_all(dst.join("p.xmp")).unwrap();

    let (status, s) = post_move(app.clone(), Some(&token), &move_body(&[&photo], &dst)).await;
    assert_eq!(status, StatusCode::OK, "半成功是逐项结果: {}", s);
    assert_eq!(s["moved"], 0, "第二份跟上了也不算全成 —— 第一份还脱钩着: {}", s);
    assert_eq!(s["halfSuccess"], 1, "{}", s);
    assert_eq!(s["items"][0]["status"], "halfSuccess", "{}", s);
    let pending: Vec<String> = s["items"][0]["pendingSidecars"]
        .as_array()
        .unwrap_or_else(|| panic!("pendingSidecars 必须是数组: {}", s))
        .iter()
        .map(|p| p.as_str().expect("每项必须是字符串").to_string())
        .collect();
    assert_eq!(
        pending,
        vec![canon_path(&stem_sidecar)],
        "只许列出**真的**没搬走的那一份(第二份已经跟走了): {}",
        s
    );
    assert!(
        dst.join("p.jpg.xmp").is_file(),
        "第一份失败不许跳过第二份候选(早退会让它永远留在旧位置)"
    );
    assert!(!name_sidecar.exists(), "第二份必须真的离开旧位置");
    assert!(stem_sidecar.is_file(), "被挡住的那份留在原地等重试");
    assert!(dst.join("p.jpg").is_file(), "照片已经在目标位置");

    // `dest` 是照片的**规范最终路径**, 所以它的父目录就是目标目录 —— 重试不需要别的信息。
    let retry_dest = std::path::PathBuf::from(
        s["items"][0]["dest"]
            .as_str()
            .expect("半成功也必须如实给出 dest(手机据此定位目标目录)"),
    )
    .parent()
    .expect("dest 必须有父目录")
    .to_path_buf();

    // ── 清掉障碍, 按响应字段**原样**重试 ──
    std::fs::remove_dir(dst.join("p.xmp")).unwrap();
    let retry_refs: Vec<&std::path::Path> =
        pending.iter().map(|p| std::path::Path::new(p)).collect();
    let (status, s) = post_move(
        app.clone(),
        Some(&token),
        &move_body(&retry_refs, &retry_dest),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "重试必须成功: {}", s);
    assert_eq!(s["moved"], 1, "重试补上了那份边车: {}", s);
    assert_eq!(s["halfSuccess"], 0, "重试之后不许再是半成功: {}", s);
    assert_eq!(s["failed"], 0, "{}", s);
    assert_eq!(s["conflict"], 0, "{}", s);
    assert_eq!(s["items"][0]["status"], "moved", "那一项收敛了: {}", s);
    assert_eq!(
        s["items"][0]["pendingSidecars"],
        serde_json::json!([]),
        "收敛后没有待补项, 且是 `[]` 而不是 `null`: {}",
        s
    );

    // ── 磁盘真相: 照片 + 两份边车都在新位置, 旧目录空了 ──
    for f in ["p.jpg", "p.xmp", "p.jpg.xmp"] {
        assert!(dst.join(f).is_file(), "{} 必须在新位置", f);
    }
    assert_eq!(
        std::fs::read(dst.join("p.xmp")).unwrap(),
        b"<x:xmpmeta rating=\"5\"/>",
        "补救搬过去的边车必须逐字节原样"
    );
    assert_eq!(
        std::fs::read(dst.join("p.jpg.xmp")).unwrap(),
        b"<x:xmpmeta rating=\"4\"/>",
        "第二份也必须逐字节原样"
    );
    assert_eq!(
        std::fs::read_dir(&src).unwrap().count(),
        0,
        "源目录必须空了(照片与两份边车都走了)"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// **批次: 逐项结果 + 逐项重试收敛。**
///
/// 一批三项: 正常搬成 / 目标同名(文件) / 目标同名(目录)。三件断言:
///   · HTTP **200** —— 请求本身没错, 是其中两项没成。压成整批 4xx 就等于把"三张里成了几张"
///     整块丢掉(与 `PUT /decisions` 同一个口径);
///   · `moved/halfSuccess/conflict/failed` 是**逐项计数**, `items[]` 每项带 `src` ——
///     手机据此知道是哪几张要重试;
///   · 修掉原因(删掉挡路的目标)后重发**待重试的那两项**能逐项收敛("可重试"必须是真的
///     逐项重试)。
///
/// 这里刻意只用 `conflict` 作为"待重试"的失败类型, 而**不**放半成功项: 半成功的照片已经
/// 离开原位置, 它的 `src` 再也送不进来了(见 `move_reports_a_half_success_when_the_sidecar_
/// cannot_follow` 里钉住的那条接口事实)。一个真正的"逐项重试"就是**重试待重试的那些路径**。
///
/// 最后钉住与 M3′"待重试"面板有关的另一条接口事实: 把**原始整批**(含已经搬走的那张)原样
/// 重发会整批 `notFound` —— 那张照片已经不在原来的位置了, 连校验都过不去(而且**一个文件都
/// 不会被搬**)。所以"全部重试"必须是"重试所有**待重试**的项", 不能是"原样重发上一次的请求体"。
#[tokio::test]
async fn move_batch_reports_each_item_per_item_and_converges_on_retry() {
    let (app, token, root) = route_app("movebatch");
    let (src, dst) = move_dirs(&root, "batch");

    let ok = src.join("ok.jpg");
    write_file(&ok, b"ok-photo");
    write_file(&src.join("ok.xmp"), b"<x:xmpmeta rating=\"3\"/>");

    let clash_file = src.join("clash_file.jpg");
    write_file(&clash_file, b"clash-photo");
    write_file(&src.join("clash_file.xmp"), b"<x:xmpmeta rating=\"2\"/>");
    let file_target = dst.join("clash_file.jpg");
    write_file(&file_target, b"existing-photo");

    // 第二种挡路的方式: 目标位置是个**目录**(不是文件)。`path_taken` 用的是
    // `symlink_metadata` —— 目录同样算"已占用", 同样是冲突, 同样不许被顶掉。
    let clash_dir = src.join("clash_dir.jpg");
    write_file(&clash_dir, b"clash-photo");
    write_file(&src.join("clash_dir.xmp"), b"<x:xmpmeta rating=\"1\"/>");
    let dir_target = dst.join("clash_dir.jpg");
    std::fs::create_dir_all(&dir_target).unwrap();

    let ok_canon = canon_path(&ok);
    let clash_file_canon = canon_path(&clash_file);
    let clash_dir_canon = canon_path(&clash_dir);
    let batch = move_body(&[&ok, &clash_file, &clash_dir], &dst);

    let (status, s) = post_move(app.clone(), Some(&token), &batch).await;
    assert_eq!(status, StatusCode::OK, "逐项失败不该变成整批请求的错误: {}", s);
    assert_eq!(s["moved"], 1, "只有 ok 能搬成: {}", s);
    assert_eq!(s["conflict"], 2, "两项都必须逐项报冲突: {}", s);
    assert_eq!(s["halfSuccess"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);

    let items = s["items"].as_array().expect("items 必须是数组");
    assert_eq!(items.len(), 3, "三项必须逐条报出来(不是一句 4xx): {}", s);
    assert_eq!(items[0]["src"].as_str().unwrap(), ok_canon, "{}", s);
    assert_eq!(items[0]["status"], "moved", "{}", s);
    assert_eq!(items[1]["src"].as_str().unwrap(), clash_file_canon, "{}", s);
    assert_eq!(items[1]["status"], "conflict", "{}", s);
    assert_eq!(items[2]["src"].as_str().unwrap(), clash_dir_canon, "{}", s);
    assert_eq!(items[2]["status"], "conflict", "目标是个目录, 同样是冲突: {}", s);
    for i in [1, 2] {
        // 冲突项的形状就是 `mover::MoveOutcome`(src/dest/status/detail/pendingSidecars),
        // 一个字段不多不少。
        assert_eq!(
            items[i].as_object().map(|o| o.len()),
            Some(5),
            "逐项结果只许有那五个字段: {}",
            items[i]
        );
        assert_eq!(
            items[i]["pendingSidecars"],
            serde_json::json!([]),
            "照片一步都没动的项没有待补边车, 且必须是 `[]` 而不是 `null`: {}",
            items[i]
        );
        assert!(
            items[i]["detail"].as_str().unwrap_or("").contains("未覆盖"),
            "冲突项必须说清没有覆盖: {}",
            s
        );
    }

    // ── 三项各自的磁盘真相 ──
    assert!(dst.join("ok.jpg").is_file(), "搬成的那张必须真的在新位置");
    assert!(dst.join("ok.xmp").is_file(), "它的边车也必须跟着走");
    assert!(!ok.exists(), "搬成的源不该残留");
    assert_eq!(
        std::fs::read(&file_target).unwrap(),
        b"existing-photo",
        "冲突项: 目标文件逐字节不变"
    );
    assert!(dir_target.is_dir(), "冲突项: 挡路的目录不许被顶掉");
    for (photo, stem) in [(&clash_file, "clash_file"), (&clash_dir, "clash_dir")] {
        assert!(photo.is_file(), "冲突项: {} 的源原地不动", stem);
        assert!(
            src.join(format!("{}.xmp", stem)).is_file() && !dst.join(format!("{}.xmp", stem)).exists(),
            "冲突项 {}: 边车也不许被单独搬过去(照片还在旧位置, 评分必须跟着旧位置)",
            stem
        );
    }

    // ── 逐项重试: 删掉两个挡路的目标, 重发**待重试的那两项** ──
    std::fs::remove_file(&file_target).unwrap();
    std::fs::remove_dir(&dir_target).unwrap();
    let (status, s) = post_move(
        app.clone(),
        Some(&token),
        &move_body(&[&clash_file, &clash_dir], &dst),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{}", s);
    assert_eq!(s["moved"], 2, "两项都必须补成(逐项重试, 不是整批重来): {}", s);
    assert_eq!(s["conflict"], 0, "{}", s);
    assert_eq!(s["halfSuccess"], 0, "{}", s);
    assert_eq!(s["failed"], 0, "{}", s);
    for (photo, sidecar) in [
        ("clash_file.jpg", "clash_file.xmp"),
        ("clash_dir.jpg", "clash_dir.xmp"),
    ] {
        assert!(dst.join(photo).is_file(), "重试后 {} 必须在新位置", photo);
        assert!(dst.join(sidecar).is_file(), "重试后边车 {} 必须跟着走", sidecar);
    }
    assert_eq!(
        std::fs::read_dir(&src).unwrap().count(),
        0,
        "两轮之后源目录必须彻底空了(照片与边车都走了)"
    );

    // ── 接口事实: 把**原始整批**原样重发 → 整批 `notFound`, 且一个文件都不动 ──
    let (status, v) = post_move(app, Some(&token), &batch).await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "已经搬走的源重发必须是 notFound(而不是静默重放): {}",
        v
    );
    assert_code_only(&v, "notFound");
    assert!(
        dst.join("ok.jpg").is_file()
            && dst.join("clash_file.jpg").is_file()
            && dst.join("clash_dir.jpg").is_file()
            && dst.join("ok.xmp").is_file()
            && dst.join("clash_file.xmp").is_file()
            && dst.join("clash_dir.xmp").is_file(),
        "被拒的重发不许动已经搬好的文件(照片与边车都在)"
    );

    std::fs::remove_dir_all(&root).ok();
}

// ════════════════════════════════════════════════════════════════════════════
// M4′ Task 3 · 只读模式 与 "谁在连我"
//
// 两件事都**必须打真请求**才证得了:
//   · "只读时写端点全被拒"是一条**面**上的性质(将来新增写端点也要自动被覆盖), 逐条枚举
//     路径的测试会用同样的方式失守 —— 所以这里除了枚举两条已知写端点, 还单独钉住判据本身
//     (未挂载路径上的 POST 也拒, 见 `read_only_refuses_write_methods_even_on_unmounted_paths`);
//   · "谁在连我"回答的是**这一层真的知道什么**, 所以断言落在形状与"不许有的字段"上。
// ════════════════════════════════════════════════════════════════════════════

/// 打真 `routes::router` 的 app, 但**配置里 read_only = true**。
///
/// 与 `route_app` 只差这一个字段 —— 刻意不复用它(那条会被几十个用例共用, 改签名等于动
/// 一大片无关的测试): 只读是"同一台服务换一种配置", 夹具就该长得跟 `route_app` 一样。
fn read_only_app(tag: &str) -> (axum::Router, String, std::path::PathBuf) {
    let root = route_root(tag);
    let token = "t".repeat(64);
    let cfg = image_filter_lib::server::ServerConfig {
        read_only: true,
        enabled: true,
        port: 0,
        token: token.clone(),
        shares: vec![root.clone()],
        ..Default::default()
    };
    (image_filter_lib::server::routes::router(cfg.into_state()), token, root)
}

/// 给一条请求塞上**连接来源**(真机上是 `start()` 通过 `into_make_service_with_connect_info`
/// 塞进去的; `oneshot` 直接打 Router 时没有那一层, 于是这里手工放一份)。
///
/// 客户端列表要断言的正是"来源地址被如实记下来了", 所以这一份必须是**真的**
/// `ConnectInfo<SocketAddr>`, 而不是另造一个字段。
fn with_peer(mut req: Request<Body>, ip_port: &str) -> Request<Body> {
    let addr: std::net::SocketAddr = ip_port.parse().expect("测试用的来源地址必须合法");
    req.extensions_mut().insert(axum::extract::ConnectInfo(addr));
    req
}

/// 打一次 `GET /api/v1/clients`。
async fn get_clients(
    app: axum::Router,
    token: Option<&str>,
    peer: Option<&str>,
) -> (StatusCode, serde_json::Value) {
    let req = get_req("/api/v1/clients", token);
    let req = match peer {
        Some(p) => with_peer(req, p),
        None => req,
    };
    let res = app.oneshot(req).await.unwrap();
    let status = res.status();
    (status, json_of(res).await)
}

/// **`GET /api/v1/clients` 必须挂在受保护清单里。**
///
/// 本文件里有一批测试是**按 `PROTECTED_PATHS` 逐条枚举**的(无 token 一律 401、正 token 必须
/// 真的挂上)。漏掉一条不会报错, 只会少覆盖一条 —— 而"谁在连我"恰好是最该要 token 的那一个。
#[test]
fn clients_endpoint_is_in_the_protected_paths_list() {
    assert!(
        PROTECTED_PATHS.contains(&"/api/v1/clients"),
        "clients 端点必须在 PROTECTED_PATHS 里, 否则按清单枚举的测试会静默漏掉它: {:?}",
        PROTECTED_PATHS
    );
}

/// **只读模式: 每一个写端点都必须被拒, 而读端点必须照常工作。**
///
/// 两半缺一不可 —— 只证明"写被拒"的话, 一个"把所有请求都拒掉"的实现也能过; 只证明"读还能用"
/// 的话, 一个根本没实现只读的实现也能过。
///
/// 而且这里**不满足于 403**: 被拒之后**磁盘必须一个字节都没动**(没有生成边车、照片没被搬走)。
/// 一个"先写再报 403"的实现会让手机的待重试队列与电脑上的实际状态永久脱钩 —— 那才是这条
/// 功能真正的危险之处, 而它只靠状态码是看不出来的。
///
/// 变异靶子: 把 `router()` 里 `refuse_writes_in_read_only` 那一层去掉 → 第一段两条写请求
/// 当场变 200 并真的写盘; 把 `is_write_method` 改成"永远 false" → 同样当场红。
#[tokio::test]
async fn read_only_refuses_every_write_endpoint_and_keeps_reads_working() {
    let _cache = TempCacheRoot::new("readonly");
    let (app, token, root) = read_only_app("ro");

    // ── 写: PUT /decisions(一条**合法**请求: 路径在共享根内、真存在) ──────────
    let photo = root.join("a.jpg");
    assert!(photo.is_file(), "夹具前提: 共享根内的照片必须真的存在");
    let sidecar = root.join("a.xmp");
    assert!(!sidecar.exists(), "夹具前提: 一开始没有边车, 下面那句'没写盘'才有意义");
    let body = decision_body(&photo, Some(5), Some("red"), false);
    let (status, v) = put_decisions(app.clone(), Some(&token), &body).await;
    assert_eq!(status, StatusCode::FORBIDDEN, "只读模式下写决策必须 403: {}", v);
    assert_code_only(&v, "forbiddenPath");
    assert!(!sidecar.exists(), "被拒的写不许在磁盘上留下任何东西(边车不许被创建)");

    // ── 写: POST /move(同样合法) ─────────────────────────────────────────────
    let dst = root.join("sub");
    let (status, v) = post_move(
        app.clone(),
        Some(&token),
        &move_body(&[photo.as_path()], &dst),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "只读模式下移动必须 403: {}", v);
    assert_code_only(&v, "forbiddenPath");
    assert!(photo.is_file(), "被拒的移动不许真的把照片搬走");
    assert!(!dst.join("a.jpg").exists(), "目标目录里不许出现那张照片");

    // ── 读: 全部照常(这是这条功能的另一半) ────────────────────────────────────
    let res = app.clone().oneshot(get_req("/api/v1/shares", Some(&token))).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "只读模式下 /shares 必须照常");
    let v = json_of(res).await;
    assert!(
        v["shares"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "读端点要回**真的**共享根, 不是一个空壳 200: {v}"
    );

    let res = app.clone().oneshot(get_req("/api/v1/drives", Some(&token))).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "只读模式下 /drives 必须照常");

    for (base, target) in [("/api/v1/browse", &root), ("/api/v1/scan", &root)] {
        let uri = format!("{}?path={}", base, urlencode(&target.to_string_lossy()));
        let res = app.clone().oneshot(get_req(&uri, Some(&token))).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK, "只读模式下 {} 必须照常", base);
    }

    let uri = format!("/api/v1/decisions?paths={}", urlencode(&photo.to_string_lossy()));
    let res = app.clone().oneshot(get_req(&uri, Some(&token))).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK, "只读模式下**读**决策必须照常");

    let (status, v) = get_clients(app.clone(), Some(&token), Some("192.168.1.23:5000")).await;
    assert_eq!(status, StatusCode::OK, "只读模式下 /clients 必须照常: {}", v);
    assert!(
        v["clients"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "开只读的时候恰恰最需要看'谁在连我': {}",
        v
    );

    // ── 对照: 同样的两条写请求, 在一台**可写**的服务上必须成功 ────────────────
    //
    // 没有这一段, 上面那两个 403 可能只是因为"请求本身有问题"(路径白名单、缺字段…),
    // 而不是因为只读 —— 那这条测试就是"因为错误的原因通过"。
    let (writable, wtoken, wroot) = route_app("rw_control");
    let wphoto = wroot.join("a.jpg");
    let (status, v) = put_decisions(
        writable.clone(),
        Some(&wtoken),
        &decision_body(&wphoto, Some(5), Some("red"), false),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "同样的写请求在可写配置上必须成功(否则只读那两条 403 什么也证明不了): {}",
        v
    );
    assert_eq!(v["written"], 1, "对照必须真的写成一项: {}", v);
    assert!(wroot.join("a.xmp").is_file(), "对照必须真的落出边车");

    let (status, v) = post_move(
        writable.clone(),
        Some(&wtoken),
        &move_body(&[wphoto.as_path()], &wroot.join("sub")),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "同样的移动在可写配置上必须成功: {}", v);

    std::fs::remove_dir_all(&root).ok();
    std::fs::remove_dir_all(&wroot).ok();
}

/// 只读模式下的**判据**是"方法", 不是"一张写端点清单" —— 代价也一并钉在这里。
///
/// 为什么值得一条测试: 计划 §Task 3 的原话是"对 `PUT /decisions` 与 `POST /move` 两个路由加
/// 一层检查", 而实现刻意做得更宽(任何非 GET/HEAD/OPTIONS)。宽出来的那部分**有代价**: 只读
/// 模式下, 一条**未挂载**路径上的 POST 会得到 403 而不是 404, 而 `router()` 的注释里说过
/// "未挂载路径仍是 404, 手机据此区分'服务没有这个功能'"。
///
/// 这条测试把那个代价写成**机器可查的事实**, 而不是留在注释里:
///   · 若有人把它改成 404(想恢复那条区分), 这里会红 —— 那时请连同 `is_write_method` 上的
///     注释一起改, 并确认"新增写端点会自动被只读覆盖"这个性质还在;
///   · 若有人把判据改窄成一张路径清单, `read_only_refuses_every_write_endpoint_...` 那条
///     仍会绿(清单里那两条还在), 但**将来**新加的写端点会静默漏掉 —— 所以这里另外钉一句
///     "GET 仍然是 404"(证明我只读挡的是写方法, 不是整个不存在的路径)。
#[tokio::test]
async fn read_only_refuses_write_methods_even_on_unmounted_paths() {
    let (app, token, root) = read_only_app("ro_unmounted");

    let res = app
        .clone()
        .oneshot(post_raw(
            "/api/v1/nope",
            Some(&token),
            Some("application/json"),
            b"{}",
        ))
        .await
        .unwrap();
    assert_eq!(
        res.status(),
        StatusCode::FORBIDDEN,
        "只读模式按**方法**拦: 未挂载路径上的写方法同样被拒(代价已记在 is_write_method 上)"
    );
    assert_code_only(&json_of(res).await, "forbiddenPath");

    // 同一条路径上的**读**: 仍是 404 —— 只读挡的是写方法, 不是"整个路径不存在"。
    let res = app
        .clone()
        .oneshot(get_req("/api/v1/nope", Some(&token)))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NOT_FOUND, "读方法上的 404 语义没有被只读改掉");
    assert_code_only(&json_of(res).await, "notFound");

    std::fs::remove_dir_all(&root).ok();
}

/// **`GET /api/v1/clients` 的形状, 以及它诚不诚实。**
///
/// 诚实的判据是两条, 而且第二条比第一条重要:
///   ① 记下来的确实是**真的来源地址**(不是编的) —— 所以夹具用 `ConnectInfo` 塞一个具体地址,
///      再断言列表里就是它;
///   ② **一行里只有 HTTP 这一层真的知道的东西**。逐个条目断言键集**恰好**是
///      `{ip, method, path, at}` —— 于是"顺手加一个设备名/位置/User-Agent"会当场红。
///      那不是洁癖: 那些字段要么读不到(设备名/位置), 要么是客户端自己写的(UA),
///      放进一列看起来像"设备清单"的东西里, 用户会拿它当事实用。
///
/// 变异靶子: 把 `ClientRequest` 加一个 `name` 字段(哪怕值恒为 `None`)→ 键集断言红。
#[tokio::test]
async fn clients_endpoint_is_honest_about_what_it_can_know() {
    let (app, token, root) = route_app("clientshape");
    let peer = "192.168.1.23:54321";

    // 先制造一次已知请求(带上来源), 再问列表。
    let res = app
        .clone()
        .oneshot(with_peer(get_req("/api/v1/shares", Some(&token)), peer))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "夹具前提: 被记录的那次请求必须成功");

    let (status, v) = get_clients(app.clone(), Some(&token), Some(peer)).await;
    assert_eq!(status, StatusCode::OK);

    // 快照本身的键集: 就这三个 —— 不许多一个"我们猜的"字段。
    let mut keys: Vec<&str> = v.as_object().expect("快照必须是对象").keys().map(|k| k.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(keys, vec!["capacity", "clients", "recorded"], "快照形状: {v}");
    assert_eq!(v["capacity"], 50, "容量是计划里写死的 50 条");
    assert!(
        v["recorded"].as_u64().unwrap_or(0) >= 2,
        "两次请求(被记录的 /shares 与这次 /clients 自己)都该在缓冲里: {v}"
    );

    let list = v["clients"].as_array().expect("clients 必须是数组");
    assert!(!list.is_empty(), "刚请求过就应该是空的吗? {v}");

    // 每一条的键集**恰好**四项。
    for c in list {
        let mut k: Vec<&str> = c.as_object().expect("每条都必须是对象").keys().map(|s| s.as_str()).collect();
        k.sort_unstable();
        assert_eq!(
            k,
            vec!["at", "ip", "method", "path"],
            "一条记录只许有 HTTP 这层真的知道的四项(设备名/位置/UA 都是编的): {c}"
        );
    }

    // ① 来源地址是真的: 那次 /shares 必须带着我们塞进去的那个 IP。
    let got = list
        .iter()
        .find(|c| c["path"] == "/api/v1/shares")
        .unwrap_or_else(|| panic!("/shares 那次请求必须被记下来: {v}"));
    assert_eq!(got["ip"], "192.168.1.23", "来源 IP 必须如实记录(不带端口): {got}");
    assert_eq!(got["method"], "GET");
    // 时刻必须真的是个时刻: 0 等于"没记时间", 而面板会把它显示成 1970 年。
    assert!(
        got["at"].as_u64().unwrap_or(0) > 1_600_000_000,
        "时刻必须是 unix 秒(不是 0/占位): {got}"
    );

    std::fs::remove_dir_all(&root).ok();
}

/// 日志里**不许出现用户的文件路径**。
///
/// `/api/v1/thumb?path=D:\照片\IMG_1.jpg` 里的 `path` 是用户的真实文件路径。这份日志的归宿是
/// 设置面板(可以被截屏、被贴出来), 而它要回答的问题("谁在连我、连哪条端点")根本不需要那个值。
/// 所以只记 `request.uri().path()`。
///
/// 变异靶子: 把 `record_client` 里的 `uri().path()` 换成 `uri().to_string()` → 下面第一句红。
#[tokio::test]
async fn clients_never_record_the_query_string_or_a_file_path() {
    let (app, token, root) = route_app("clientquery");
    let enc = urlencode(&root.to_string_lossy());
    let uri = format!("/api/v1/scan?path={}", enc);
    let peer = "10.9.9.9:40000";

    let res = app
        .clone()
        .oneshot(with_peer(get_req(&uri, Some(&token)), peer))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK, "夹具前提: scan 必须真的成功");

    let (_, v) = get_clients(app.clone(), Some(&token), Some(peer)).await;
    let list = v["clients"].as_array().expect("clients 是数组");
    let scan = list
        .iter()
        .find(|c| c["path"] == "/api/v1/scan")
        .unwrap_or_else(|| panic!("那次 scan 必须被记下来(按端点路径): {v}"));
    assert_eq!(scan["ip"], "10.9.9.9");

    for c in list {
        let p = c["path"].as_str().unwrap_or("");
        assert!(!p.contains('?'), "日志里不许有查询串: {c}");
        assert!(
            !p.contains(&root.to_string_lossy().to_string()),
            "日志里不许出现用户的目录: {c}"
        );
        assert!(p.starts_with("/api/v1/"), "记的必须是端点路径: {c}");
    }

    std::fs::remove_dir_all(&root).ok();
}

/// **未鉴权的请求一条都不许进日志。**
///
/// 这钉的是中间件链的**顺序**(鉴权在记录的外层, 见 `router()`): 反过来的话, 任何一个拿着错
/// token 的探针都能凭着狂发请求把用户真正的历史挤出环形缓冲 —— 一个连不上的陌生人能远程清空
/// "谁在连我"。这是**可观测**的: 只发两条请求(一条未鉴权、一条 /clients), 缓冲里就只该有一条。
///
/// 变异靶子: 把 `record_client` 那一层挪到 `require_bearer` **外面** → `recorded` 变成 2, 红。
#[tokio::test]
async fn an_unauthenticated_request_is_never_recorded() {
    let (app, token, root) = route_app("clientnoauth");

    let res = app
        .clone()
        .oneshot(get_req("/api/v1/shares", None))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED, "夹具前提: 无 token 必须 401");

    let (status, v) = get_clients(app.clone(), Some(&token), Some("192.168.1.9:1234")).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        v["recorded"], 1,
        "只有那条带 token 的 /clients 自己该被记下 —— 未鉴权的 401 不许进日志: {v}"
    );
    assert_eq!(v["clients"][0]["path"], "/api/v1/clients");

    std::fs::remove_dir_all(&root).ok();
}

/// **被只读模式拦下的写请求, 同样要进日志。**
///
/// 这也是中间件链顺序的一半(记录在只读拦截的外层): "刚才有人在试着写、被我拦了"正是用户打开
/// 这个列表想看的东西。少了它, 用户开了只读之后看到的列表会莫名其妙地安静, 反而以为没人连。
///
/// 变异靶子: 把两层换个次序(`refuse_writes_in_read_only` 在外、`record_client` 在内) →
/// 那条 PUT 不会被记下, 下面"找得到 PUT /decisions"当场红。
#[tokio::test]
async fn a_read_only_refusal_is_still_recorded() {
    let (app, token, root) = read_only_app("clientrefused");
    let photo = root.join("a.jpg");
    assert!(photo.is_file(), "夹具前提");
    let peer = "192.168.7.7:9000";

    // 这一次写要**带上来源**: 下面要断言"连被拒的那条也记下了来源地址" —— 不带来源的话
    // 它记的就是 `ip: null`(那也是诚实的), 但那条断言就白写了。
    let body = serde_json::to_vec(&decision_body(&photo, Some(4), None, false)).unwrap();
    let res = app
        .clone()
        .oneshot(with_peer(
            put_raw("/api/v1/decisions", Some(&token), Some("application/json"), &body),
            peer,
        ))
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::FORBIDDEN, "夹具前提: 只读下这次写必须被拒");
    assert_code_only(&json_of(res).await, "forbiddenPath");

    let (status, v) = get_clients(app.clone(), Some(&token), Some(peer)).await;
    assert_eq!(status, StatusCode::OK);
    // 两条: 被拒的那次 PUT, 以及这次 /clients 自己(记录发生在处理器之前, 所以它在里面)。
    assert_eq!(v["recorded"], 2, "被拒的写也必须留下痕迹: {v}");
    let refused = v["clients"]
        .as_array()
        .expect("clients 是数组")
        .iter()
        .find(|c| c["path"] == "/api/v1/decisions")
        .unwrap_or_else(|| panic!("被只读拦下的那次 PUT 必须被记下来: {v}"));
    assert_eq!(refused["method"], "PUT");
    assert_eq!(refused["ip"], "192.168.7.7");

    std::fs::remove_dir_all(&root).ok();
}

