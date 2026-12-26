// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
use std::io::{BufReader, Cursor, Read};
use std::path::Path;

/// 头部试读上限。kamadak-exif 对 JPEG/PNG/WebP/HEIF 只取 EXIF 段,
/// 但对 TIFF 类格式(ARW/NEF/DNG/CR2 等多数 RAW)会 read_to_end 把整个
/// 文件(50MB 量级)读进内存,只为解析文件头部的 IFD。
/// 这里先只读头部 4MiB 试解析: RAW 的 IFD/ExifIFD 通常在内嵌预览图
/// 之前或紧随其后,4MiB 覆盖绝大多数机型;解析器对任何越界的 IFD/字段值
/// 都返回 Truncated 错误(不会静默丢字段),所以试读成功即与整文件解析
/// 结果完全一致,失败则回退整文件读,行为不退化。代价: 少数 EXIF 靠后
/// 的文件会多读一次头部,换来批量扫描时内存与读卡 IO 大幅下降。
const EXIF_HEAD_BYTES: u64 = 4 * 1024 * 1024;

pub(crate) fn open_exif(path: &Path) -> Option<exif::Exif> {
    let file = std::fs::File::open(path).ok()?;
    let file_len = file.metadata().map(|m| m.len()).unwrap_or(0);

    if file_len > EXIF_HEAD_BYTES {
        let mut head = Vec::with_capacity(EXIF_HEAD_BYTES as usize);
        if file
            .take(EXIF_HEAD_BYTES)
            .read_to_end(&mut head)
            .is_ok()
        {
            if let Ok(parsed) =
                exif::Reader::new().read_from_container(&mut Cursor::new(head))
            {
                return Some(parsed);
            }
            // 头部试读失败: EXIF 可能在 4MiB 之后,回退整文件读(旧行为)
            let file = std::fs::File::open(path).ok()?;
            let mut reader = BufReader::new(file);
            return exif::Reader::new().read_from_container(&mut reader).ok();
        }
        // 头部读取本身出错(拔卡等): 不再重试,直接按无 EXIF 处理
        return None;
    }

    let mut reader = BufReader::new(file);
    exif::Reader::new().read_from_container(&mut reader).ok()
}

/// 读取 EXIF Orientation 值（1-8, 无则 None）— images.rs 缩略图/全图方向校正统一走这里
pub(crate) fn orientation(path: &Path) -> Option<u16> {
    let exif_reader = open_exif(path)?;
    let value = exif_reader
        .fields()
        .find(|f| f.tag == exif::Tag::Orientation)
        .and_then(|f| f.value.get_uint(0))
        .map(|v| v as u16);
    value
}

/// 读取第一个匹配 tag 的文本值（importer.rs 的日期/相机字段收敛用）
pub(crate) fn first_text_field(path: &Path, tags: &[exif::Tag]) -> Option<String> {
    let exif_reader = open_exif(path)?;
    let value = exif_reader
        .fields()
        .find(|f| tags.contains(&f.tag))
        .map(|f| f.display_value().to_string());
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn write_temp(name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!(
            "imagefilter-exif-test-{}-{}",
            std::process::id(),
            name
        ));
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(bytes).unwrap();
        path
    }

    /// 最小小端 TIFF: IFD0 含 Orientation=6; make_offset 给定时再加一个
    /// Make 字段,其字符串放在该偏移处(用于构造"字段值在头部之外")。
    fn build_tiff(make_offset: Option<u32>, total_len: usize) -> Vec<u8> {
        let mut data = vec![0u8; total_len.max(64)];
        data[0..2].copy_from_slice(b"II");
        data[2..4].copy_from_slice(&42u16.to_le_bytes());
        data[4..8].copy_from_slice(&8u32.to_le_bytes()); // IFD0 at 8
        let entries: u16 = if make_offset.is_some() { 2 } else { 1 };
        data[8..10].copy_from_slice(&entries.to_le_bytes());
        // entry 0: Orientation(0x0112) SHORT count=1 value=6
        let e = 10;
        data[e..e + 2].copy_from_slice(&0x0112u16.to_le_bytes());
        data[e + 2..e + 4].copy_from_slice(&3u16.to_le_bytes());
        data[e + 4..e + 8].copy_from_slice(&1u32.to_le_bytes());
        data[e + 8..e + 10].copy_from_slice(&6u16.to_le_bytes());
        let mut next = e + 12;
        if let Some(ofs) = make_offset {
            // entry 1: Make(0x010F) ASCII count=6, value at ofs
            let e = next;
            data[e..e + 2].copy_from_slice(&0x010Fu16.to_le_bytes());
            data[e + 2..e + 4].copy_from_slice(&2u16.to_le_bytes());
            data[e + 4..e + 8].copy_from_slice(&6u32.to_le_bytes());
            data[e + 8..e + 12].copy_from_slice(&ofs.to_le_bytes());
            next = e + 12;
            data[ofs as usize..ofs as usize + 6].copy_from_slice(b"SONY\0\0");
        }
        // next IFD offset = 0 (data 已清零,显式写明)
        data[next..next + 4].copy_from_slice(&0u32.to_le_bytes());
        data
    }

    #[test]
    fn small_tiff_parses() {
        let path = write_temp("small.tif", &build_tiff(None, 64));
        assert_eq!(orientation(&path), Some(6));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn large_file_with_exif_in_head_parses_from_head() {
        // 有效 EXIF 头 + 尾部填充到超过头部上限: 应走头部试读并成功
        let len = EXIF_HEAD_BYTES as usize + 1024 * 1024;
        let path = write_temp("large-head.tif", &build_tiff(None, len));
        assert_eq!(orientation(&path), Some(6));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn field_value_beyond_head_falls_back_to_full_read() {
        // Make 字符串在 4MiB 之后: 头部试读必然截断报错,必须回退整文件
        // 读并拿到完整结果,而不是返回 None 或丢字段
        let ofs = EXIF_HEAD_BYTES as u32 + 4096;
        let len = ofs as usize + 4096;
        let path = write_temp("large-fallback.tif", &build_tiff(Some(ofs), len));
        assert_eq!(orientation(&path), Some(6));
        let make = first_text_field(&path, &[exif::Tag::Make]);
        assert!(make.as_deref().is_some_and(|s| s.contains("SONY")));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn missing_file_returns_none() {
        assert!(open_exif(Path::new("/nonexistent/imagefilter-nope.arw")).is_none());
    }
}
