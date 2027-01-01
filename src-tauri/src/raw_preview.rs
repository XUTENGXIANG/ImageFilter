// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
//! RAW 内嵌 JPEG 预览提取 —— 定点读取版(2026-12-31)。
//!
//! 旧实现(`scanner::images::extract_largest_preview_full` 旧版)把整个
//! RAW(40–60MB)读进内存再逐字节扫 SOI: 合成 40MB 样本实测 193–304ms/张
//! (本机热缓存; SD 卡上还要加上整文件读卡 IO), 批量缩略图时这就是
//! "网格半天出不来"的来源之一, 且内存峰值 = 文件大小 × 并发数。
//!
//! 本模块的顺序(每一步失败都落到下一步, 绝不比旧实现差):
//!   1. 内存 LRU(键 = 路径+大小+mtime 纳秒指纹, 硬顶 48MiB / 24 条):
//!      查看器预览、缩略图、分析器对同一张图只提取一次, 字节以
//!      `Arc<Vec<u8>>` 共享, 不克隆大图。
//!   2. 容器定点解析, 只 seek 读目录与预览区段, 不整文件进内存:
//!      - TIFF 系(ARW/NEF/DNG/CR2/ORF/RW2/PEF/SRW): 走 IFD 链 +
//!        SubIFDs + ExifIFD, 收集 JPEGInterchangeFormat(513/514)与
//!        单 strip/tile 的 JPEG 压缩(Compression 6/7)候选, 只读候选
//!        头部验 SOF 尺寸, 取面积最大者整段读出。顺带拿到 Orientation,
//!        调用方不必再为方向把文件头读一遍。
//!      - CR3(ISO-BMFF): 走 box 树找 PRVW/THMB, 在其 payload 头部定位
//!        JPEG SOI 后整段读出。
//!      - RAF(富士): 文件头 84/88 字节处的 JPEG 偏移/长度(BE u32)。
//!   3. 流式扫描兜底(旧行为的超集): 8MiB 分块扫 SOI, 候选单独 seek
//!      读出并按 JPEG 段结构算真实 EOI(旧版"见 FFD9 就停"会被内嵌
//!      JPEG 自带 EXIF 缩略图的 EOI 提前截断), 内存有界。
//!
//! 安全边界: 所有偏移/长度都做 checked 运算并与文件长度求交; 预览段
//! 上限 32MiB; IFD 数量/条目数有硬顶, 坏文件最坏是回退扫描, 不会
//! 无限循环或分配失控。只读源文件, 不写任何字节。

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};

/// 预览 JPEG 段大小硬顶。相机内嵌预览最大约全尺寸 JPEG(几 MB),
/// 32MiB 已远超; 超过的一定是解析错位, 拒绝而不是分配。
const MAX_PREVIEW_BYTES: u64 = 32 * 1024 * 1024;
/// 候选验尺寸时只读的头部字节数(SOF 段在 JPEG 前部)。
const HEAD_PROBE_BYTES: u64 = 256 * 1024;
/// IFD 遍历硬顶(链 + SubIFD + ExifIFD 合计), 防环/坏偏移死循环。
const MAX_IFDS: usize = 32;
/// 单个 IFD 条目数硬顶(TIFF 规范下真实文件远小于此)。
const MAX_IFD_ENTRIES: usize = 512;
/// 内存 LRU 硬顶: 总字节与条目数, 任一触顶即淘汰最旧。
const LRU_MAX_BYTES: usize = 48 * 1024 * 1024;
const LRU_MAX_ENTRIES: usize = 24;
/// 流式扫描分块大小。
const SCAN_CHUNK: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PreviewSource {
    /// TIFF IFD 定点定位(ARW/NEF/DNG/CR2/ORF/RW2/PEF/SRW)
    TiffIfd,
    /// CR3 的 PRVW/THMB box
    Cr3Box,
    /// RAF 文件头偏移
    RafHeader,
    /// 流式 SOI 扫描兜底
    ScanFallback,
}

#[derive(Debug, Clone)]
pub(crate) struct EmbeddedPreview {
    pub width: u32,
    pub height: u32,
    /// JPEG 原始字节(Arc 共享, 调用方解码/落盘都借用, 不克隆)
    pub bytes: Arc<Vec<u8>>,
    /// 容器里声明的 Orientation(1–8); 扫描兜底/无标签时为 None,
    /// 调用方需自行回退 EXIF 读取。
    pub orientation: Option<u16>,
    pub source: PreviewSource,
}

// ── 内存 LRU ────────────────────────────────────────────────────────

#[derive(PartialEq, Eq, Hash, Clone)]
struct Fingerprint {
    path: String,
    size: u64,
    mtime_nanos: u128,
}

fn fingerprint(path: &Path) -> Option<Fingerprint> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(Fingerprint {
        path: path.to_string_lossy().into_owned(),
        size: meta.len(),
        mtime_nanos,
    })
}

struct Lru {
    map: HashMap<Fingerprint, EmbeddedPreview>,
    /// 访问顺序, 尾部最新; 条目数 ≤24, 线性维护足够便宜。
    order: Vec<Fingerprint>,
    bytes: usize,
}

impl Lru {
    fn get(&mut self, key: &Fingerprint) -> Option<EmbeddedPreview> {
        let hit = self.map.get(key)?.clone();
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            let k = self.order.remove(pos);
            self.order.push(k);
        }
        Some(hit)
    }

    fn put(&mut self, key: Fingerprint, value: EmbeddedPreview) {
        let size = value.bytes.len();
        if size > LRU_MAX_BYTES {
            return; // 单条就超顶: 不缓存, 也不挤掉别人
        }
        if let Some(old) = self.map.insert(key.clone(), value) {
            self.bytes -= old.bytes.len();
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        self.bytes += size;
        self.order.push(key);
        while self.bytes > LRU_MAX_BYTES || self.order.len() > LRU_MAX_ENTRIES {
            let victim = self.order.remove(0);
            if let Some(old) = self.map.remove(&victim) {
                self.bytes -= old.bytes.len();
            }
        }
    }
}

fn lru() -> &'static Mutex<Lru> {
    static LRU: OnceLock<Mutex<Lru>> = OnceLock::new();
    LRU.get_or_init(|| {
        Mutex::new(Lru {
            map: HashMap::new(),
            order: Vec::new(),
            bytes: 0,
        })
    })
}

/// 同图并发提取去重: 64 把条纹锁按指纹哈希分片。查看器预览与批量
/// 缩略图同时要同一张图时, 后到者等前者提取完直接命中 LRU,
/// 而不是两边各读一遍卡。条纹数固定, 无泄漏。
fn stripe_lock(key: &Fingerprint) -> &'static Mutex<()> {
    static STRIPES: OnceLock<Vec<Mutex<()>>> = OnceLock::new();
    let stripes = STRIPES.get_or_init(|| (0..64).map(|_| Mutex::new(())).collect());
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    &stripes[(h.finish() % 64) as usize]
}

// ── 对外入口 ────────────────────────────────────────────────────────

/// 提取 RAW 内嵌的最大 JPEG 预览。失败返回 None, 调用方走既有
/// 全解码链(WIC/rawler/JXL), 行为不比旧版差。
pub(crate) fn extract(path: &Path) -> Option<EmbeddedPreview> {
    let key = fingerprint(path)?;
    if let Some(hit) = lru().lock().ok()?.get(&key) {
        return Some(hit);
    }
    let _guard = stripe_lock(&key).lock().ok()?;
    // 等锁期间别人可能已经提取完
    if let Some(hit) = lru().lock().ok()?.get(&key) {
        return Some(hit);
    }
    let found = extract_uncached(path)?;
    if let Ok(mut cache) = lru().lock() {
        cache.put(key, found.clone());
    }
    Some(found)
}

/// 缩略图专用: 取"够用里最小"的内嵌预览(>=min_edge 中面积最小者)。
/// 旧版缩略图也解最大内嵌图(常 6000px)再缩到 300, 解码成本占大头;
/// 多数 RAW 另有 1600px 级预览, 解它快一个数量级。无合适档位回退最大。
pub(crate) fn extract_sized(path: &Path, min_edge: u32) -> Option<EmbeddedPreview> {
    extract_uncached_sized(path, min_edge)
}

fn extract_uncached(path: &Path) -> Option<EmbeddedPreview> {
    extract_uncached_sized(path, 0)
}

fn extract_uncached_sized(path: &Path, min_edge: u32) -> Option<EmbeddedPreview> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len < 16 {
        return None;
    }
    let mut magic = [0u8; 16];
    file.read_exact(&mut magic).ok()?;

    // RAF: "FUJIFILMCCD-RAW " 头, JPEG 偏移/长度在 84/88(BE u32)
    if magic.starts_with(b"FUJIFILMCCD-RAW") {
        if let Some(p) = extract_raf(&mut file, file_len) {
            return Some(p);
        }
    }
    // CR3 / ISO-BMFF: 第一个 box 是 ftyp
    if &magic[4..8] == b"ftyp" {
        if let Some(p) = extract_cr3(&mut file, file_len) {
            return Some(p);
        }
    }
    // TIFF 系(含 ORF/RW2 的魔数变体)
    if is_tiff_magic(&magic) {
        if let Some(p) = extract_tiff(&mut file, file_len, &magic, min_edge) {
            return Some(p);
        }
    }
    // 兜底: 流式扫描(覆盖 MakerNote 里藏预览的 NEF、未知容器等)
    scan_fallback(&mut file, file_len)
}

fn is_tiff_magic(magic: &[u8; 16]) -> bool {
    // II*\0 / MM\0* 标准; ORF: IIRO / MMOR; RW2: IIU\0
    matches!(
        &magic[..4],
        b"II*\0" | b"MM\0*" | b"IIRO" | b"MMOR" | b"IIU\0"
    )
}

// ── 定点读取小工具 ──────────────────────────────────────────────────

fn read_at(file: &mut File, offset: u64, len: u64) -> Option<Vec<u8>> {
    if len == 0 || len > MAX_PREVIEW_BYTES {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut buf = vec![0u8; len as usize];
    file.read_exact(&mut buf).ok()?;
    Some(buf)
}

/// 校验一段字节是完整 JPEG 并返回 (宽, 高, 真实长度)。
/// 真实长度按段结构走到 EOI: 段内嵌的 EXIF 缩略图 EOI 不算数,
/// 熵数据里的 FF00 填充与 RSTn 也不算数 —— 这正是旧扫描版
/// "见 FFD9 就截断"会切坏带 EXIF 缩略图的内嵌预览的原因。
pub(crate) fn jpeg_extent(data: &[u8]) -> Option<(u32, u32, usize)> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }
    let mut dims: Option<(u32, u32)> = None;
    let mut i = 2usize;
    loop {
        // 找段头: 0xFF 后跟非 0x00、非 0xFF 的标记
        if i + 1 >= data.len() || data[i] != 0xFF {
            return None;
        }
        let mut j = i;
        while j < data.len() && data[j] == 0xFF {
            j += 1;
        }
        if j >= data.len() {
            return None;
        }
        let marker = data[j];
        i = j + 1;
        match marker {
            0xD9 => {
                // EOI
                let (w, h) = dims?;
                return Some((w, h, i));
            }
            0x01 | 0xD0..=0xD7 => continue, // 独立标记, 无长度
            0x00 => return None,            // 段结构里不该出现填充
            _ => {}
        }
        if i + 1 >= data.len() {
            return None;
        }
        let seg_len = u16::from_be_bytes([data[i], data[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > data.len() {
            return None;
        }
        if marker == 0xC0 || marker == 0xC1 || marker == 0xC2 {
            if seg_len < 8 {
                return None;
            }
            let h = u16::from_be_bytes([data[i + 3], data[i + 4]]) as u32;
            let w = u16::from_be_bytes([data[i + 5], data[i + 6]]) as u32;
            if w == 0 || h == 0 {
                return None;
            }
            dims = Some((w, h));
        }
        i += seg_len;
        if marker == 0xDA {
            // SOS 之后是熵编码数据: 扫到下一个真标记
            // (FF00 = 填充的 FF, FFD0–D7 = RSTn, 其余 FFxx = 下一段/EOI)
            loop {
                let pos = find_byte(&data[i..], 0xFF)? + i;
                if pos + 1 >= data.len() {
                    return None;
                }
                let next = data[pos + 1];
                if next == 0x00 || (0xD0..=0xD7).contains(&next) {
                    i = pos + 2;
                    continue;
                }
                if next == 0xFF {
                    i = pos + 1; // 填充 FF, 继续
                    continue;
                }
                i = pos;
                break;
            }
        }
    }
}

/// SWAR 找字节: 8 字节一轮, 比逐字节快数倍, 不引 memchr 依赖。
fn find_byte(haystack: &[u8], needle: u8) -> Option<usize> {
    let broadcast = u64::from_ne_bytes([needle; 8]);
    let mut i = 0;
    while i + 8 <= haystack.len() {
        let word = u64::from_ne_bytes(haystack[i..i + 8].try_into().ok()?);
        let x = word ^ broadcast;
        // 经典 haszero: 某个字节为 0 时对应高位置 1
        let hit = x.wrapping_sub(0x0101_0101_0101_0101) & !x & 0x8080_8080_8080_8080;
        if hit != 0 {
            return Some(i + (hit.trailing_zeros() / 8) as usize);
        }
        i += 8;
    }
    haystack[i..].iter().position(|&b| b == needle).map(|p| i + p)
}

// ── TIFF 系 ─────────────────────────────────────────────────────────

struct TiffReader<'a> {
    file: &'a mut File,
    file_len: u64,
    le: bool,
}

impl TiffReader<'_> {
    fn u16_at(&mut self, off: u64) -> Option<u16> {
        let b = read_at(self.file, off, 2)?;
        Some(if self.le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        })
    }
    fn u32_at(&mut self, off: u64) -> Option<u32> {
        let b = read_at(self.file, off, 4)?;
        Some(if self.le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        })
    }
    fn parse_u16(&self, b: &[u8]) -> u16 {
        if self.le {
            u16::from_le_bytes([b[0], b[1]])
        } else {
            u16::from_be_bytes([b[0], b[1]])
        }
    }
    fn parse_u32(&self, b: &[u8]) -> u32 {
        if self.le {
            u32::from_le_bytes([b[0], b[1], b[2], b[3]])
        } else {
            u32::from_be_bytes([b[0], b[1], b[2], b[3]])
        }
    }

    /// 读一个 IFD 的全部条目: tag -> 整数值列表(只解 SHORT/LONG,
    /// 其余类型忽略)。值数组在 IFD 外时定点读, 条数封顶 64。
    fn read_ifd(&mut self, offset: u64) -> Option<(HashMap<u16, Vec<u32>>, u64)> {
        if offset == 0 || offset + 2 > self.file_len {
            return None;
        }
        let count = self.u16_at(offset)? as usize;
        if count > MAX_IFD_ENTRIES {
            return None;
        }
        let entries_len = (count as u64) * 12;
        let raw = read_at(self.file, offset + 2, entries_len + 4)?;
        let next = self.parse_u32(&raw[entries_len as usize..]) as u64;
        let mut tags: HashMap<u16, Vec<u32>> = HashMap::new();
        for i in 0..count {
            let e = &raw[i * 12..i * 12 + 12];
            let tag = self.parse_u16(&e[0..2]);
            let typ = self.parse_u16(&e[2..4]);
            let n = self.parse_u32(&e[4..8]) as usize;
            let width = match typ {
                3 => 2usize, // SHORT
                4 => 4usize, // LONG
                _ => continue,
            };
            if n == 0 || n > 4096 {
                continue;
            }
            let total = width * n;
            let value_bytes: Vec<u8> = if total <= 4 {
                e[8..8 + total].to_vec()
            } else {
                let at = self.parse_u32(&e[8..12]) as u64;
                match read_at(self.file, at, total.min(64 * 4) as u64) {
                    Some(b) => b,
                    None => continue,
                }
            };
            let mut values = Vec::with_capacity(n.min(64));
            for k in 0..n.min(64) {
                let v = if width == 2 {
                    self.parse_u16(&value_bytes[k * 2..k * 2 + 2]) as u32
                } else {
                    self.parse_u32(&value_bytes[k * 4..k * 4 + 4])
                };
                values.push(v);
            }
            tags.insert(tag, values);
        }
        Some((tags, next))
    }
}

fn extract_tiff(file: &mut File, file_len: u64, magic: &[u8; 16], min_edge: u32) -> Option<EmbeddedPreview> {
    let le = &magic[..2] == b"II";
    let mut reader = TiffReader { file, file_len, le };
    let first_ifd = {
        let b = read_at(reader.file, 4, 4)?;
        reader.parse_u32(&b) as u64
    };

    // BFS 走 IFD 链 + SubIFDs(330) + ExifIFD(34665); visited 防环
    let mut queue: Vec<u64> = vec![first_ifd];
    let mut visited: Vec<u64> = Vec::new();
    let mut orientation: Option<u16> = None;
    // 候选: (声明面积, 偏移, 长度); 面积未知记 0, 验头部时以 SOF 为准
    let mut candidates: Vec<(u64, u64)> = Vec::new();

    while let Some(off) = queue.pop() {
        if off == 0 || visited.contains(&off) || visited.len() >= MAX_IFDS {
            continue;
        }
        visited.push(off);
        let Some((tags, next)) = reader.read_ifd(off) else {
            continue;
        };
        if next != 0 {
            queue.push(next);
        }
        if let Some(subs) = tags.get(&330) {
            queue.extend(subs.iter().map(|&v| v as u64));
        }
        if let Some(exif) = tags.get(&34665) {
            queue.extend(exif.iter().map(|&v| v as u64));
        }
        if orientation.is_none() {
            if let Some(v) = tags.get(&274).and_then(|v| v.first()) {
                if (1..=8).contains(v) {
                    orientation = Some(*v as u16);
                }
            }
        }
        // JPEGInterchangeFormat / Length: EXIF 缩略图与多数相机预览走这里
        if let (Some(off_v), Some(len_v)) = (
            tags.get(&513).and_then(|v| v.first()),
            tags.get(&514).and_then(|v| v.first()),
        ) {
            candidates.push((*off_v as u64, *len_v as u64));
        }
        // 单 strip / 单 tile 的 JPEG 压缩子图(DNG 预览、ARW 预览常见)
        let compression = tags.get(&259).and_then(|v| v.first()).copied().unwrap_or(1);
        if compression == 6 || compression == 7 {
            for (off_tag, len_tag) in [(273u16, 279u16), (324, 325)] {
                if let (Some(offs), Some(lens)) = (tags.get(&off_tag), tags.get(&len_tag)) {
                    if offs.len() == 1 && lens.len() == 1 {
                        candidates.push((offs[0] as u64, lens[0] as u64));
                    }
                }
            }
        }
    }

    pick_best_candidate(reader.file, file_len, &candidates, orientation, PreviewSource::TiffIfd, min_edge)
}

/// 候选逐个只读头部验 SOF, 取面积最大者整段读出并验完整性。
fn pick_best_candidate(
    file: &mut File,
    file_len: u64,
    candidates: &[(u64, u64)],
    orientation: Option<u16>,
    source: PreviewSource,
    min_edge: u32,
) -> Option<EmbeddedPreview> {
    let mut valid: Vec<(u64, u32, u32, u64, u64)> = Vec::new();
    for &(off, len) in candidates {
        if len < 4 || len > MAX_PREVIEW_BYTES || off.checked_add(len).map_or(true, |end| end > file_len) {
            continue;
        }
        let probe_len = len.min(HEAD_PROBE_BYTES);
        let Some(head) = read_at(file, off, probe_len) else {
            continue;
        };
        // 头部探针可能截断在熵数据里, jpeg_extent 会因找不到 EOI 失败;
        // 这里只要求解析出 SOF 尺寸, 用 images::jpeg_dimensions 同款逻辑
        let Some((w, h)) = crate::scanner::images::jpeg_dimensions(&head) else {
            continue;
        };
        valid.push((w as u64 * h as u64, w, h, off, len));
    }
    // min_edge>0: 够用里最小; 否则最大。无够用档位回退最大。
    let chosen = if min_edge > 0 {
        valid.iter().filter(|(_, w, h, ..)| (*w).max(*h) >= min_edge)
            .min_by_key(|(a, ..)| *a)
            .or_else(|| valid.iter().max_by_key(|(a, ..)| *a))
    } else {
        valid.iter().max_by_key(|(a, ..)| *a)
    };
    let &(_, w, h, off, len) = chosen?;
    let mut bytes = read_at(file, off, len)?;
    // 整段校验: 必须能走到 EOI; 尾部填充(对齐字节)裁掉
    let (vw, vh, extent) = jpeg_extent(&bytes)?;
    if vw != w || vh != h {
        return None;
    }
    bytes.truncate(extent);
    Some(EmbeddedPreview {
        width: w,
        height: h,
        bytes: Arc::new(bytes),
        orientation,
        source,
    })
}

// ── RAF ─────────────────────────────────────────────────────────────

fn extract_raf(file: &mut File, file_len: u64) -> Option<EmbeddedPreview> {
    let head = read_at(file, 84, 8)?;
    let off = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as u64;
    let len = u32::from_be_bytes([head[4], head[5], head[6], head[7]]) as u64;
    pick_best_candidate(file, file_len, &[(off, len)], None, PreviewSource::RafHeader, 0)
}

// ── CR3 (ISO-BMFF) ──────────────────────────────────────────────────

fn extract_cr3(file: &mut File, file_len: u64) -> Option<EmbeddedPreview> {
    // 顶层 box 顺序走, 进 moov 后找 PRVW/THMB(佳能 CR3 的预览/缩略图)。
    // box 头: size u32 BE + type 4cc; size=1 时跟 64 位 largesize,
    // size=0 表示到文件尾。只读 box 头, payload 定点读。
    let mut candidates: Vec<(u64, u64)> = Vec::new();
    let mut stack: Vec<(u64, u64)> = vec![(0, file_len)]; // (起始, 结束)
    let mut boxes_seen = 0usize;
    while let Some((mut pos, end)) = stack.pop() {
        while pos + 8 <= end && boxes_seen < 512 {
            boxes_seen += 1;
            let Some(head) = read_at(file, pos, 16.min(end - pos)) else {
                break;
            };
            let size32 = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as u64;
            let kind = &head[4..8];
            let (header_len, box_len) = if size32 == 1 {
                if head.len() < 16 {
                    break;
                }
                let large = u64::from_be_bytes(head[8..16].try_into().ok()?);
                (16u64, large)
            } else if size32 == 0 {
                (8u64, end - pos)
            } else {
                (8u64, size32)
            };
            if box_len < header_len || pos.checked_add(box_len).map_or(true, |e| e > end) {
                break;
            }
            let payload = pos + header_len;
            let payload_len = box_len - header_len;
            match kind {
                b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => {
                    stack.push((payload, pos + box_len));
                }
                b"PRVW" | b"THMB" => {
                    // payload 头部有佳能私有字段, JPEG SOI 在其后不远处;
                    // 只探前 4KiB 定位 SOI, 候选长度取到 box 尾
                    let probe = read_at(file, payload, payload_len.min(4096))?;
                    let mut i = 0;
                    while i + 2 < probe.len() {
                        if probe[i] == 0xFF && probe[i + 1] == 0xD8 && probe[i + 2] == 0xFF {
                            candidates.push((payload + i as u64, payload_len - i as u64));
                            break;
                        }
                        i += 1;
                    }
                }
                _ => {}
            }
            pos += box_len;
        }
    }
    if candidates.is_empty() {
        return None;
    }
    pick_best_candidate(file, file_len, &candidates, None, PreviewSource::Cr3Box, 0)
}

// ── 流式扫描兜底 ────────────────────────────────────────────────────

fn scan_fallback(file: &mut File, file_len: u64) -> Option<EmbeddedPreview> {
    // 分块找 SOI(FF D8 FF); 候选单独 seek 读 ≤32MiB 验 extent。
    // 已确认的预览区段整段跳过, 避免把预览内部的 EXIF 缩略图
    // 当成独立候选重复验证。内存峰值 = 一块 + 一段, 与文件大小无关。
    let mut best: Option<EmbeddedPreview> = None;
    let mut pos: u64 = 0;
    let mut carry: Vec<u8> = Vec::new(); // 跨块的尾巴(≤2 字节)
    while pos < file_len {
        let want = ((file_len - pos) as usize).min(SCAN_CHUNK);
        let Some(mut chunk) = read_at(file, pos, want as u64) else {
            break;
        };
        let chunk_start = pos - carry.len() as u64;
        if !carry.is_empty() {
            let mut merged = std::mem::take(&mut carry);
            merged.append(&mut chunk);
            chunk = merged;
        }
        let mut i = 0usize;
        let mut skip_to: Option<u64> = None;
        while i + 2 < chunk.len() {
            let Some(rel) = find_byte(&chunk[i..], 0xFF) else {
                break;
            };
            let at = i + rel;
            if at + 2 >= chunk.len() {
                break;
            }
            if chunk[at + 1] == 0xD8 && chunk[at + 2] == 0xFF {
                let abs = chunk_start + at as u64;
                // 候选段增量读: 预览 JPEG 通常 <8MiB, 一上来读满
                // 32MiB 上限等于把传感器数据也读一遍。4→8→16→32
                // 翻倍试, extent 成功即停; 读到文件尾还失败就是坏候选。
                let mut seg_found: Option<(Vec<u8>, u32, u32, usize)> = None;
                let mut try_len = 4 * 1024 * 1024u64;
                loop {
                    let seg_len = (file_len - abs).min(try_len).min(MAX_PREVIEW_BYTES);
                    let Some(seg) = read_at(file, abs, seg_len) else {
                        break;
                    };
                    if let Some((w, h, extent)) = jpeg_extent(&seg) {
                        seg_found = Some((seg, w, h, extent));
                        break;
                    }
                    if seg_len >= MAX_PREVIEW_BYTES || abs + seg_len >= file_len {
                        break;
                    }
                    try_len *= 2;
                }
                if let Some((seg, w, h, extent)) = seg_found {
                    {
                        let area = w as u64 * h as u64;
                        if best.as_ref().map_or(true, |b| area > b.width as u64 * b.height as u64) {
                            let mut bytes = seg;
                            bytes.truncate(extent);
                            best = Some(EmbeddedPreview {
                                width: w,
                                height: h,
                                bytes: Arc::new(bytes),
                                orientation: None,
                                source: PreviewSource::ScanFallback,
                            });
                        }
                        // 跳过整个已确认区段(含其内部缩略图)
                        let next_abs = abs + extent as u64;
                        if next_abs > pos + want as u64 {
                            skip_to = Some(next_abs);
                            break;
                        }
                        i = (next_abs - chunk_start) as usize;
                        continue;
                    }
                }
            }
            i = at + 1;
        }
        if let Some(next) = skip_to {
            pos = next;
            carry.clear();
            continue;
        }
        // 保留尾部 2 字节防 SOI 跨块
        let keep = chunk.len().min(2);
        carry = chunk[chunk.len() - keep..].to_vec();
        pos += want as u64;
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x % 251) as u8, (y % 241) as u8, ((x + y) % 239) as u8])
        });
        let mut buf = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85)
            .encode_image(&img)
            .unwrap();
        buf
    }

    fn write_temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "imagefilter-rawprev-{}-{}",
            std::process::id(),
            name
        ));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    /// 合成 TIFF RAW: IFD0(Orientation + SubIFDs) -> SubIFD(513/514
    /// 指向内嵌 JPEG) + 尾部填充模拟传感器数据。
    fn synth_tiff_raw(jpeg: &[u8], orientation: u16, le: bool, tail_pad: usize) -> Vec<u8> {
        // 布局: 头8 | IFD0@8(2条目=2+24+4=30) | SubIFD@38(4条目=2+48+4=54) | JPEG@92
        let jpeg_off = 92u32;
        let mut v: Vec<u8> = Vec::new();
        let u16b = |x: u16| if le { x.to_le_bytes() } else { x.to_be_bytes() };
        let u32b = |x: u32| if le { x.to_le_bytes() } else { x.to_be_bytes() };
        v.extend_from_slice(if le { b"II" } else { b"MM" });
        v.extend_from_slice(&u16b(42));
        v.extend_from_slice(&u32b(8));
        // IFD0: Orientation(274), SubIFDs(330)
        v.extend_from_slice(&u16b(2));
        for (tag, typ, val) in [(274u16, 3u16, orientation as u32), (330, 4, 38)] {
            v.extend_from_slice(&u16b(tag));
            v.extend_from_slice(&u16b(typ));
            v.extend_from_slice(&u32b(1));
            if typ == 3 {
                v.extend_from_slice(&u16b(val as u16));
                v.extend_from_slice(&[0, 0]);
            } else {
                v.extend_from_slice(&u32b(val));
            }
        }
        v.extend_from_slice(&u32b(0)); // next IFD
        // SubIFD: NewSubfileType(254)=1, Compression(259)=7, 513, 514
        v.extend_from_slice(&u16b(4));
        for (tag, val) in [
            (254u16, 1u32),
            (259, 7),
            (513, jpeg_off),
            (514, jpeg.len() as u32),
        ] {
            v.extend_from_slice(&u16b(tag));
            v.extend_from_slice(&u16b(4)); // LONG
            v.extend_from_slice(&u32b(1));
            v.extend_from_slice(&u32b(val));
        }
        v.extend_from_slice(&u32b(0));
        assert_eq!(v.len(), jpeg_off as usize);
        v.extend_from_slice(jpeg);
        v.resize(v.len() + tail_pad, 0x5A);
        v
    }

    #[test]
    fn tiff_subifd_preview_extracted_with_orientation() {
        let jpeg = encode_jpeg(800, 600);
        for (le, name) in [(true, "le.arw"), (false, "be.nef")] {
            let path = write_temp(name, &synth_tiff_raw(&jpeg, 6, le, 1 << 20));
            let got = extract(&path).expect("应提取到内嵌预览");
            assert_eq!((got.width, got.height), (800, 600));
            assert_eq!(got.orientation, Some(6));
            assert_eq!(got.source, PreviewSource::TiffIfd);
            assert_eq!(&got.bytes[..], &jpeg[..]);
            let _ = std::fs::remove_file(&path);
        }
    }

    #[test]
    fn truncated_preview_rejected_and_falls_back() {
        // 514 谎报长度超出文件尾: TIFF 路径必须拒绝, 扫描兜底也救不回
        // (JPEG 本身被截断) -> None, 调用方走全解码, 不拿坏图糊弄。
        let jpeg = encode_jpeg(320, 240);
        let mut raw = synth_tiff_raw(&jpeg, 1, true, 0);
        raw.truncate(92 + jpeg.len() / 2);
        let path = write_temp("trunc.arw", &raw);
        assert!(extract(&path).is_none());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn no_preview_returns_none() {
        let path = write_temp("empty.arw", &synth_tiff_raw(&[], 1, true, 4096));
        // 513 指向填充字节, 不是 JPEG -> 无候选 -> 扫描也无 SOI -> None
        assert!(extract(&path).is_none());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn scan_fallback_finds_unreferenced_jpeg() {
        // 无 TIFF 引用(MakerNote 藏预览的形态): 垃圾头 + JPEG + 垃圾尾
        let jpeg = encode_jpeg(640, 480);
        let mut raw = vec![0x11u8; 100_000];
        raw.extend_from_slice(&jpeg);
        raw.resize(raw.len() + 100_000, 0x22);
        let path = write_temp("scan.nef", &raw);
        let got = extract(&path).expect("扫描兜底应找到");
        assert_eq!((got.width, got.height), (640, 480));
        assert_eq!(got.source, PreviewSource::ScanFallback);
        assert_eq!(&got.bytes[..], &jpeg[..]);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn jpeg_extent_ignores_embedded_exif_thumbnail_eoi() {
        // 构造带 EXIF 缩略图的 JPEG: APP1 段里塞一张完整小 JPEG。
        // 旧"见 FFD9 就停"会在缩略图 EOI 处截断主图; extent 必须走全程。
        let main = encode_jpeg(400, 300);
        let thumb = encode_jpeg(64, 48);
        let mut app1_payload = b"Exif\0\0".to_vec();
        app1_payload.extend_from_slice(&thumb);
        let mut crafted = vec![0xFF, 0xD8, 0xFF, 0xE1];
        crafted.extend_from_slice(&((app1_payload.len() + 2) as u16).to_be_bytes());
        crafted.extend_from_slice(&app1_payload);
        crafted.extend_from_slice(&main[2..]); // 主图其余段
        let (w, h, extent) = jpeg_extent(&crafted).expect("应解析成功");
        assert_eq!((w, h), (400, 300));
        assert_eq!(extent, crafted.len());
    }

    #[test]
    fn cr3_prvw_box_extracted() {
        let jpeg = encode_jpeg(720, 480);
        let mut v: Vec<u8> = Vec::new();
        let bx = |kind: &[u8; 4], payload: &[u8]| -> Vec<u8> {
            let mut b = Vec::new();
            b.extend_from_slice(&((payload.len() + 8) as u32).to_be_bytes());
            b.extend_from_slice(kind);
            b.extend_from_slice(payload);
            b
        };
        v.extend_from_slice(&bx(b"ftyp", b"crx \0\0\0\0crx "));
        // PRVW payload: 佳能私有头(宽高等等) + JPEG
        let mut prvw = vec![0u8; 24];
        prvw.extend_from_slice(&jpeg);
        let moov = bx(b"moov", &bx(b"PRVW", &prvw));
        v.extend_from_slice(&moov);
        v.resize(v.len() + 1_000_000, 0x33); // mdat 模拟
        let path = write_temp("synth.cr3", &v);
        let got = extract(&path).expect("CR3 PRVW 应提取");
        assert_eq!((got.width, got.height), (720, 480));
        assert_eq!(got.source, PreviewSource::Cr3Box);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn raf_header_offset_extracted() {
        let jpeg = encode_jpeg(600, 400);
        let mut v = vec![0u8; 128];
        v[..15].copy_from_slice(b"FUJIFILMCCD-RAW");
        v[84..88].copy_from_slice(&128u32.to_be_bytes());
        v[88..92].copy_from_slice(&(jpeg.len() as u32).to_be_bytes());
        v.extend_from_slice(&jpeg);
        v.resize(v.len() + 500_000, 0x44);
        let path = write_temp("synth.raf", &v);
        let got = extract(&path).expect("RAF 应提取");
        assert_eq!((got.width, got.height), (600, 400));
        assert_eq!(got.source, PreviewSource::RafHeader);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn lru_evicts_by_bytes_and_entries() {
        let mut cache = Lru {
            map: HashMap::new(),
            order: Vec::new(),
            bytes: 0,
        };
        let mk = |name: &str, size: usize| {
            (
                Fingerprint {
                    path: name.into(),
                    size: 1,
                    mtime_nanos: 1,
                },
                EmbeddedPreview {
                    width: 1,
                    height: 1,
                    bytes: Arc::new(vec![0u8; size]),
                    orientation: None,
                    source: PreviewSource::ScanFallback,
                },
            )
        };
        // 条目硬顶
        for i in 0..(LRU_MAX_ENTRIES + 5) {
            let (k, val) = mk(&format!("f{}", i), 16);
            cache.put(k, val);
        }
        assert_eq!(cache.order.len(), LRU_MAX_ENTRIES);
        assert!(cache.bytes <= LRU_MAX_BYTES);
        // 字节硬顶: 两条 30MiB 只能留一条
        let (k1, v1) = mk("big1", 30 * 1024 * 1024);
        let (k2, v2) = mk("big2", 30 * 1024 * 1024);
        cache.put(k1, v1);
        cache.put(k2.clone(), v2);
        assert!(cache.bytes <= LRU_MAX_BYTES);
        assert!(cache.get(&k2).is_some());
    }

    #[test]
    fn find_byte_matches_naive() {
        let data: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
        for needle in [0u8, 1, 127, 250, 255] {
            assert_eq!(
                find_byte(&data, needle),
                data.iter().position(|&b| b == needle),
                "needle {}",
                needle
            );
        }
        assert_eq!(find_byte(&[], 0xFF), None);
        assert_eq!(find_byte(&[0xFF], 0xFF), Some(0));
    }

    /// 基准探针(默认忽略): 对 IMAGEFILTER_PROBE_DIR 下的 RAW 计时提取,
    /// 与旧版 probe_embedded_preview 同口径, 数字可直接对比。
    /// 运行: IMAGEFILTER_PROBE_DIR=/tmp/if-bench/raw cargo test --lib bench_extract -- --ignored --nocapture
    #[test]
    #[ignore = "基准探针 — 需要样本目录"]
    fn bench_extract() {
        let dir = std::env::var("IMAGEFILTER_PROBE_DIR").expect("未设置 IMAGEFILTER_PROBE_DIR");
        let mut files: Vec<_> = walkdir::WalkDir::new(&dir)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_file())
            .map(|e| e.path().to_path_buf())
            .collect();
        files.sort();
        assert!(!files.is_empty(), "样本目录为空");
        // 冷提取(绕过 LRU 的真实成本靠改名? 同指纹第二次会命中缓存,
        // 这里第一遍是冷、第二遍是热, 分开报)
        for round in 0..2 {
            let t0 = std::time::Instant::now();
            let mut hits = 0;
            for f in &files {
                if extract(f).is_some() {
                    hits += 1;
                }
            }
            let total = t0.elapsed();
            println!(
                "round{} files={} hits={} total_ms={:.1} per_file_ms={:.2}",
                round,
                files.len(),
                hits,
                total.as_secs_f64() * 1000.0,
                total.as_secs_f64() * 1000.0 / files.len() as f64
            );
        }
        for f in &files {
            if let Some(p) = extract(f) {
                println!(
                    "{} {}x{} source={:?} jpegMB={:.2}",
                    f.file_name().unwrap().to_string_lossy(),
                    p.width,
                    p.height,
                    p.source,
                    p.bytes.len() as f64 / 1_048_576.0
                );
            }
        }
    }
}
