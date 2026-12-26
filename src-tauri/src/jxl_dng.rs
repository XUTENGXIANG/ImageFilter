// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
//! JPEG XL 压缩 DNG（Compression = 52546，DNG 1.7）的预览解码。
//!
//! 背景：Lightroom 14+ 的 HDR / 全景合成把主图和所有预览子图都存成
//! JPEG XL，rawler / tinydng / WIC 三条链都解不了（见项目日志 §17）。
//! 2026-11 试过纯 Rust 的 `jxl-oxide`，解出的 tile 是常数灰度图，放弃。
//! 现在改用 JPEG XL 项目官方的纯 Rust 解码器 `jxl`（jxl-rs，Chrome /
//! Firefox 在用，BSD-3-Clause，无 C 依赖，Windows 构建不需要额外工具链）。
//!
//! 选图策略（颜色正确性优先）：
//! 1. **渲染好的预览子图**（Photometric = 2 RGB / 1 BlackIsZero）——
//!    Lightroom 已经做完白平衡和色调映射，解出来就是能看的 sRGB 图；
//! 2. 没有合格预览时才解 **LinearRaw 主图**——解码器按码流内嵌的色彩
//!    描述输出，线性传递函数时补 sRGB gamma。没做相机色彩矩阵 / 白平衡
//!    还原，颜色可能有偏差，但远好于空白；这类文件通常都有预览子图，
//!    主图只是兜底。
//!
//! 数据安全：全程只读源文件（seek + read），不写任何东西；缓存写入仍走
//! images.rs 的原子写路径。解码包 `catch_unwind`，坏文件只会返回 None，
//! 不会把进程带崩。行/列交织（Row/ColumnInterleaveFactor > 1，CFA 用）
//! 不支持，直接放弃而不是拼出一张错位的图。

use std::collections::HashSet;
use std::io::{Read, Seek, SeekFrom};

const COMPRESSION_JXL: u32 = 52546;
const TAG_SUBIFDS: u16 = 330;
const TAG_ROW_INTERLEAVE: u16 = 52547;
const TAG_COLUMN_INTERLEAVE: u16 = 52548;
/// 像素数上限：全景合成主图可达上亿像素，预览用途不需要硬解，
/// 超限时宁可失败走降级提示，也不要吃掉几个 GB 内存。
const MAX_PIXELS: u64 = 120_000_000;

// ---------------------------------------------------------------- TIFF 读取

struct TiffReader {
    file: std::fs::File,
    le: bool,
    len: u64,
}

impl TiffReader {
    fn open(path: &std::path::Path) -> Option<Self> {
        let mut file = std::fs::File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        let mut head = [0u8; 8];
        file.read_exact(&mut head).ok()?;
        let le = match &head[..2] {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        let magic = u16_at(&head, le, 2)?;
        if magic != 42 {
            return None; // BigTIFF(43) 不处理
        }
        Some(Self { file, le, len })
    }

    fn ifd0_offset(&mut self) -> Option<u64> {
        let head = self.read_range(0, 8)?;
        u32_at(&head, self.le, 4).map(|v| v as u64)
    }

    fn read_range(&mut self, offset: u64, size: usize) -> Option<Vec<u8>> {
        if offset.checked_add(size as u64)? > self.len {
            return None;
        }
        self.file.seek(SeekFrom::Start(offset)).ok()?;
        let mut buf = vec![0u8; size];
        self.file.read_exact(&mut buf).ok()?;
        Some(buf)
    }
}

fn u16_at(buf: &[u8], le: bool, off: usize) -> Option<u16> {
    let b = buf.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([b[0], b[1]])
    } else {
        u16::from_be_bytes([b[0], b[1]])
    })
}

fn u32_at(buf: &[u8], le: bool, off: usize) -> Option<u32> {
    let b = buf.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
    } else {
        u32::from_be_bytes([b[0], b[1], b[2], b[3]])
    })
}

fn type_size(typ: u16) -> Option<usize> {
    Some(match typ {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 | 13 => 4,
        5 | 10 | 12 | 16 | 17 | 18 => 8,
        _ => return None,
    })
}

/// 一个 IFD 的全部条目：tag -> 整数值列表（只解析整数类型，
/// RATIONAL 等非整数 tag 直接跳过，本模块用不到）。
fn read_ifd(reader: &mut TiffReader, offset: u64) -> Option<(Vec<(u16, Vec<u32>)>, u64)> {
    let count_buf = reader.read_range(offset, 2)?;
    let n = u16_at(&count_buf, reader.le, 0)? as usize;
    if n == 0 || n > 1024 {
        return None;
    }
    let body = reader.read_range(offset + 2, n * 12 + 4)?;
    let next = u32_at(&body, reader.le, n * 12)? as u64;
    let mut entries = Vec::new();
    for i in 0..n {
        let p = i * 12;
        let tag = u16_at(&body, reader.le, p)?;
        let typ = u16_at(&body, reader.le, p + 2)?;
        let count = u32_at(&body, reader.le, p + 4)? as usize;
        let Some(width) = type_size(typ) else { continue };
        // 只收整数类型；count 上限防止坏文件让这里分配巨量内存
        if !matches!(typ, 1 | 3 | 4 | 13) || count > 1_000_000 {
            continue;
        }
        let total = width.checked_mul(count)?;
        let raw = if total <= 4 {
            body.get(p + 8..p + 8 + total)?.to_vec()
        } else {
            let at = u32_at(&body, reader.le, p + 8)? as u64;
            reader.read_range(at, total)?
        };
        let mut values = Vec::with_capacity(count);
        for k in 0..count {
            let v = match width {
                1 => raw[k] as u32,
                2 => u16_at(&raw, reader.le, k * 2)? as u32,
                _ => u32_at(&raw, reader.le, k * 4)?,
            };
            values.push(v);
        }
        entries.push((tag, values));
    }
    Some((entries, next))
}

fn tag_first(entries: &[(u16, Vec<u32>)], tag: u16) -> Option<u32> {
    entries
        .iter()
        .find(|(t, _)| *t == tag)
        .and_then(|(_, v)| v.first().copied())
}

fn tag_values<'a>(entries: &'a [(u16, Vec<u32>)], tag: u16) -> Option<&'a [u32]> {
    entries
        .iter()
        .find(|(t, _)| *t == tag)
        .map(|(_, v)| v.as_slice())
}

// ---------------------------------------------------------------- 候选子图

#[derive(Debug, Clone)]
struct JxlIfd {
    width: u32,
    height: u32,
    photometric: u32,
    samples_per_pixel: u32,
    /// (tile/strip 宽, 高, [(偏移, 字节数)...])，按行优先排列
    cell_w: u32,
    cell_h: u32,
    cells: Vec<(u64, u64)>,
}

impl JxlIfd {
    fn long_edge(&self) -> u32 {
        self.width.max(self.height)
    }
    /// 渲染好的预览（Lightroom 已做完色彩处理）vs LinearRaw 主图
    fn is_rendered_preview(&self) -> bool {
        matches!(self.photometric, 1 | 2)
    }
}

fn collect_jxl_ifds(reader: &mut TiffReader) -> Vec<JxlIfd> {
    let mut out = Vec::new();
    let mut visited = HashSet::new();
    let mut stack: Vec<(u64, usize)> = Vec::new();
    if let Some(ifd0) = reader.ifd0_offset() {
        stack.push((ifd0, 0));
    }
    while let Some((offset, depth)) = stack.pop() {
        if offset == 0 || depth > 3 || !visited.insert(offset) {
            continue;
        }
        let Some((entries, next)) = read_ifd(reader, offset) else {
            continue;
        };
        if next != 0 {
            stack.push((next, depth));
        }
        if let Some(subs) = tag_values(&entries, TAG_SUBIFDS) {
            for &sub in subs {
                stack.push((sub as u64, depth + 1));
            }
        }
        if let Some(ifd) = parse_jxl_ifd(&entries) {
            out.push(ifd);
        }
    }
    out
}

fn parse_jxl_ifd(entries: &[(u16, Vec<u32>)]) -> Option<JxlIfd> {
    if tag_first(entries, 259)? != COMPRESSION_JXL {
        return None;
    }
    // 行/列交织是 CFA 的存法，拼图前要先去交织；不支持就放弃，
    // 不能拼出一张错位的图冒充预览。
    for tag in [TAG_ROW_INTERLEAVE, TAG_COLUMN_INTERLEAVE] {
        if tag_first(entries, tag).unwrap_or(1) > 1 {
            return None;
        }
    }
    let width = tag_first(entries, 256)?;
    let height = tag_first(entries, 257)?;
    let photometric = tag_first(entries, 262).unwrap_or(2);
    let samples_per_pixel = tag_first(entries, 277).unwrap_or(3);
    if width == 0
        || height == 0
        || width as u64 * height as u64 > MAX_PIXELS
        || !matches!(photometric, 1 | 2 | 34892)
        || !matches!(samples_per_pixel, 1 | 3)
    {
        return None;
    }
    // Tiles 优先，其次 Strips
    let (cell_w, cell_h, offsets, counts) =
        if let (Some(tw), Some(th), Some(off), Some(cnt)) = (
            tag_first(entries, 322),
            tag_first(entries, 323),
            tag_values(entries, 324),
            tag_values(entries, 325),
        ) {
            (tw, th, off.to_vec(), cnt.to_vec())
        } else if let (Some(off), Some(cnt)) =
            (tag_values(entries, 273), tag_values(entries, 279))
        {
            let rows = tag_first(entries, 278).unwrap_or(height).min(height).max(1);
            (width, rows, off.to_vec(), cnt.to_vec())
        } else {
            return None;
        };
    if cell_w == 0 || cell_h == 0 || offsets.len() != counts.len() || offsets.is_empty() {
        return None;
    }
    let expect = (width.div_ceil(cell_w) as usize) * (height.div_ceil(cell_h) as usize);
    if offsets.len() < expect {
        return None;
    }
    let cells = offsets
        .iter()
        .zip(counts.iter())
        .take(expect)
        .map(|(&o, &c)| (o as u64, c as u64))
        .collect();
    Some(JxlIfd {
        width,
        height,
        photometric,
        samples_per_pixel,
        cell_w,
        cell_h,
        cells,
    })
}

// ---------------------------------------------------------------- 解码

/// 解一个 tile/strip 的 JXL 码流为 RGB8（灰度扩成 RGB）。
/// 返回 (宽, 高, 像素, 是否线性传递函数)。
fn decode_cell(data: &[u8], gray: bool) -> Option<(usize, usize, Vec<u8>, bool)> {
    use jxl::api::*;
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let mut options = JxlDecoderOptions::default();
        options.adjust_orientation = false; // 方向由调用方按 EXIF 统一处理
        options.sample_limit = Some((MAX_PIXELS as usize).saturating_mul(4));
        let mut input: &[u8] = data;
        let dec = JxlDecoder::new(options);
        let mut dec = match dec.process(&mut input, None).ok()? {
            ProcessingResult::Complete { result } => result,
            ProcessingResult::NeedsMoreInput { .. } => return None,
        };
        let (w, h) = dec.basic_info().size;
        if w == 0 || h == 0 || w as u64 * h as u64 > MAX_PIXELS {
            return None;
        }
        let linear_tf = match dec.embedded_color_profile() {
            JxlColorProfile::Simple(JxlColorEncoding::RgbColorSpace {
                transfer_function,
                ..
            })
            | JxlColorProfile::Simple(JxlColorEncoding::GrayscaleColorSpace {
                transfer_function,
                ..
            }) => *transfer_function == JxlTransferFunction::Linear,
            _ => false,
        };
        let extra = dec.basic_info().extra_channels.len();
        let channels = if gray { 1 } else { 3 };
        dec.set_pixel_format(JxlPixelFormat {
            color_type: if gray {
                JxlColorType::Grayscale
            } else {
                JxlColorType::Rgb
            },
            color_data_format: Some(JxlDataFormat::U8 { bit_depth: 8 }),
            extra_channel_format: vec![None; extra],
        });
        let dec = match dec.process(&mut input, None).ok()? {
            ProcessingResult::Complete { result } => result,
            ProcessingResult::NeedsMoreInput { .. } => return None,
        };
        let mut buf = vec![0u8; w * h * channels];
        let mut buffers = vec![JxlOutputBuffer::new(&mut buf, h, w * channels)];
        match dec.process(&mut input, &mut buffers, None).ok()? {
            ProcessingResult::Complete { .. } => {}
            ProcessingResult::NeedsMoreInput { .. } => return None,
        }
        Some((w, h, buf, linear_tf))
    }));
    result.ok().flatten()
}

fn decode_ifd(reader: &mut TiffReader, ifd: &JxlIfd) -> Option<image::DynamicImage> {
    let gray = ifd.samples_per_pixel == 1;
    let mut canvas = image::RgbImage::new(ifd.width, ifd.height);
    let cols = ifd.width.div_ceil(ifd.cell_w);
    for (idx, &(offset, byte_count)) in ifd.cells.iter().enumerate() {
        let data = reader.read_range(offset, usize::try_from(byte_count).ok()?)?;
        let (cw, ch, pixels, linear_tf) = decode_cell(&data, gray)?;
        let origin_x = (idx as u32 % cols) * ifd.cell_w;
        let origin_y = (idx as u32 / cols) * ifd.cell_h;
        // 码流尺寸应与 tile 网格吻合（边缘 tile 可以更小）；对不上说明
        // 这不是我们理解的存法，放弃整张而不是拼错位图。
        if cw as u32 > ifd.cell_w || ch as u32 > ifd.cell_h {
            return None;
        }
        let gamma = if linear_tf {
            Some(linear_to_srgb_lut())
        } else {
            None
        };
        for y in 0..ch as u32 {
            if origin_y + y >= ifd.height {
                break;
            }
            for x in 0..cw as u32 {
                if origin_x + x >= ifd.width {
                    break;
                }
                let i = (y as usize * cw + x as usize) * if gray { 1 } else { 3 };
                let mut rgb = if gray {
                    [pixels[i], pixels[i], pixels[i]]
                } else {
                    [pixels[i], pixels[i + 1], pixels[i + 2]]
                };
                if let Some(lut) = &gamma {
                    rgb = [lut[rgb[0] as usize], lut[rgb[1] as usize], lut[rgb[2] as usize]];
                }
                canvas.put_pixel(origin_x + x, origin_y + y, image::Rgb(rgb));
            }
        }
    }
    Some(image::DynamicImage::ImageRgb8(canvas))
}

fn linear_to_srgb_lut() -> [u8; 256] {
    let mut lut = [0u8; 256];
    for (i, v) in lut.iter_mut().enumerate() {
        let linear = i as f32 / 255.0;
        let srgb = if linear <= 0.003_130_8 {
            linear * 12.92
        } else {
            1.055 * linear.powf(1.0 / 2.4) - 0.055
        };
        *v = (srgb.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    lut
}

// ---------------------------------------------------------------- 对外入口

/// 全图：优先最大的渲染预览子图（≥1500 长边），没有再解 LinearRaw 主图。
pub(crate) fn decode_jxl_dng_full(path: &std::path::Path) -> Option<image::DynamicImage> {
    let mut reader = TiffReader::open(path)?;
    let ifds = collect_jxl_ifds(&mut reader);
    let pick = ifds
        .iter()
        .filter(|f| f.is_rendered_preview() && f.long_edge() >= 1500)
        .max_by_key(|f| f.long_edge())
        .or_else(|| ifds.iter().max_by_key(|f| f.long_edge()))?;
    decode_ifd(&mut reader, pick)
}

/// 预览/缩略图：优先刚好够大的渲染预览子图（解得快），
/// 没有再退到其他子图。`min_long_edge` 是够用门槛，不是硬要求。
pub(crate) fn decode_jxl_dng_preview(
    path: &std::path::Path,
    min_long_edge: u32,
) -> Option<image::DynamicImage> {
    let mut reader = TiffReader::open(path)?;
    let ifds = collect_jxl_ifds(&mut reader);
    let pick = ifds
        .iter()
        .filter(|f| f.is_rendered_preview() && f.long_edge() >= min_long_edge)
        .min_by_key(|f| f.long_edge())
        .or_else(|| {
            ifds.iter()
                .filter(|f| f.long_edge() >= min_long_edge)
                .min_by_key(|f| f.long_edge())
        })
        .or_else(|| ifds.iter().max_by_key(|f| f.long_edge()))?;
    decode_ifd(&mut reader, pick)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 测试样本：64×48 纯色图用 cjxl -q 95 编的裸码流（ff 0a 开头），
    // 与 Lightroom 写进 DNG tile 的是同一种存法。
    const TILE_RED: &[u8] = &[
        0xff, 0x0a, 0xcb, 0x40, 0x42, 0x71, 0x21, 0x00, 0x12, 0x88, 0x00, 0x48, 0x01, 0x07,
        0xa1, 0x28, 0x01, 0x00, 0x50, 0xa1, 0x32, 0xca, 0xb8, 0xc1, 0xcb, 0xb9, 0x9e, 0x2f,
        0x3f, 0x74, 0x58, 0x4c, 0xdb, 0xb8, 0xce, 0xd0, 0x56, 0xdb, 0x16, 0x96, 0x24, 0x8a,
        0x8c, 0x63, 0x93, 0x74, 0x02, 0x87, 0x90, 0x02, 0x4b, 0x2e, 0x5e, 0xbc, 0x18, 0xe3,
        0xc5, 0x18, 0xe3, 0xc5, 0x78, 0xf1, 0x62, 0xbc, 0x18, 0x2c, 0x2f, 0xc6, 0x18, 0x8f,
        0x69, 0xa6, 0x56, 0x00, 0x98, 0xff, 0x17, 0x7a, 0xdf, 0x0f, 0xc0, 0x98, 0xc2, 0xcc,
        0x15, 0xe9, 0x01, 0x1c, 0x08, 0x20, 0x28, 0xd5, 0x2b, 0x49, 0x00,
    ];
    const TILE_BLUE: &[u8] = &[
        0xff, 0x0a, 0xcb, 0x40, 0x42, 0x71, 0x21, 0x00, 0x12, 0x88, 0x00, 0x28, 0x01, 0x07,
        0xa1, 0x28, 0x01, 0x00, 0x50, 0xa1, 0x32, 0xca, 0xb8, 0xc1, 0xcb, 0xb9, 0x9e, 0x2f,
        0x3f, 0x74, 0x58, 0x4c, 0xdb, 0xb8, 0xce, 0xd0, 0x56, 0xdb, 0x16, 0x96, 0x24, 0x8a,
        0x8c, 0x63, 0x93, 0x74, 0x02, 0x87, 0x90, 0x02, 0x2b, 0x2e, 0xc6, 0x60, 0x5c, 0x0c,
        0x8e, 0x8b, 0xf1, 0xe2, 0xc5, 0x60, 0x75, 0x31, 0xc6, 0x63, 0x1a, 0xc9, 0x5a, 0x04,
        0x20, 0xa0, 0xba, 0xa8, 0x30, 0x47, 0x38, 0x41, 0x00, 0x09, 0xe2, 0x08, 0x30, 0xb7,
        0x4a, 0x12, 0x00,
    ];

    /// 构造最小 JXL DNG：128×48，两个 64×48 tile（左红右蓝）。
    fn build_dng(photometric: u16, tiles: [&[u8]; 2]) -> Vec<u8> {
        // 布局：头(8) | IFD | tile 偏移/字节数数组 | tile 数据
        let entries: Vec<(u16, u16, u32, [u8; 4])> = vec![
            (256, 4, 1, 128u32.to_le_bytes()),          // ImageWidth
            (257, 4, 1, 48u32.to_le_bytes()),           // ImageLength
            (259, 3, 1, [0x42, 0xCD, 0, 0]),           // Compression=52546
            (262, 3, 1, photometric.to_le_bytes().into_iter().chain([0, 0]).collect::<Vec<_>>().try_into().unwrap()),
            (277, 3, 1, [3, 0, 0, 0]),                 // SamplesPerPixel
            (322, 4, 1, 64u32.to_le_bytes()),           // TileWidth
            (323, 4, 1, 48u32.to_le_bytes()),           // TileLength
            (324, 4, 2, [0; 4]),                       // TileOffsets（后填）
            (325, 4, 2, [0; 4]),                       // TileByteCounts（后填）
        ];
        let ifd_len = 2 + entries.len() * 12 + 4;
        let arrays_at = 8 + ifd_len;
        let data_at = arrays_at + 16;
        let tile0_at = data_at as u32;
        let tile1_at = tile0_at + tiles[0].len() as u32;

        let mut v = Vec::new();
        v.extend_from_slice(b"II");
        v.extend_from_slice(&42u16.to_le_bytes());
        v.extend_from_slice(&8u32.to_le_bytes());
        v.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (tag, typ, count, mut val) in entries {
            if tag == 324 {
                val = (arrays_at as u32).to_le_bytes();
            }
            if tag == 325 {
                val = (arrays_at as u32 + 8).to_le_bytes();
            }
            v.extend_from_slice(&tag.to_le_bytes());
            v.extend_from_slice(&typ.to_le_bytes());
            v.extend_from_slice(&count.to_le_bytes());
            v.extend_from_slice(&val);
        }
        v.extend_from_slice(&0u32.to_le_bytes());
        v.extend_from_slice(&tile0_at.to_le_bytes());
        v.extend_from_slice(&tile1_at.to_le_bytes());
        v.extend_from_slice(&(tiles[0].len() as u32).to_le_bytes());
        v.extend_from_slice(&(tiles[1].len() as u32).to_le_bytes());
        v.extend_from_slice(tiles[0]);
        v.extend_from_slice(tiles[1]);
        v
    }

    fn write_tmp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join("image_filter_jxl_dng");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn decodes_tiled_jxl_preview_with_color() {
        let path = write_tmp("rgb.dng", &build_dng(2, [TILE_RED, TILE_BLUE]));
        let img = decode_jxl_dng_preview(&path, 64).expect("应能解出预览");
        assert_eq!((img.width(), img.height()), (128, 48));
        let rgb = img.to_rgb8();
        let left = rgb.get_pixel(32, 24).0;
        let right = rgb.get_pixel(96, 24).0;
        // 左红右蓝，且不是灰度（jxl-oxide 当年就是死在这里）
        assert!(left[0] > 150 && left[1] < 100 && left[2] < 100, "左半应为红: {left:?}");
        assert!(right[2] > 150 && right[0] < 100 && right[1] < 100, "右半应为蓝: {right:?}");
    }

    #[test]
    fn decodes_linearraw_main_image() {
        // Photometric=34892 的主图走同一条 tile 解码路
        let path = write_tmp("linear.dng", &build_dng(34892, [TILE_RED, TILE_BLUE]));
        let img = decode_jxl_dng_full(&path).expect("应能解出主图");
        assert_eq!((img.width(), img.height()), (128, 48));
    }

    #[test]
    fn corrupt_tile_returns_none_not_panic() {
        let junk = [0xFFu8, 0x0A, 0x00, 0x01, 0x02, 0x03];
        let path = write_tmp("corrupt.dng", &build_dng(2, [&junk, &junk]));
        assert!(decode_jxl_dng_preview(&path, 64).is_none());
        assert!(decode_jxl_dng_full(&path).is_none());
    }

    #[test]
    fn non_jxl_dng_returns_none() {
        // Compression 改成 7（JPEG）就不该被本模块接管
        let mut bytes = build_dng(2, [TILE_RED, TILE_BLUE]);
        let pos = bytes.windows(2).position(|w| w == [0x42, 0xCD]).unwrap();
        bytes[pos] = 7;
        bytes[pos + 1] = 0;
        let path = write_tmp("plain.dng", &bytes);
        assert!(decode_jxl_dng_preview(&path, 64).is_none());
    }
}
