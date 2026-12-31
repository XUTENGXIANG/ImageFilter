// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 查看器辅助叠加层纯算法: 焦点峰值(focus peaking)+ 高光/阴影裁切警告。
//
// 设计约束(性能第一):
// - 纯函数, 输入 RGBA 像素、输出两张 RGBA 掩码(静态层=峰值+欠曝,
//   闪烁层=过曝), 查看器负责 canvas 绘制与周期闪烁(只切换
//   闪烁层 canvas 的 opacity, 不重算像素)。
// - 分析分辨率由调用方封顶(见 OVERLAY_MAX_EDGE): 峰值描的是边缘,
//   1280 长边足够判断合焦, 全尺寸逐像素只会让切图卡顿。
// - 单遍扫描 + 预计算亮度, 无中间大数组; 1280×853 实测
//   见 scripts/bench-overlay.mjs(目标 <50ms, 不阻塞交互帧)。

/** 分析长边上限: 超过就等比缩小再算(掩码 CSS 拉伸回图面, 边缘略糊
 *  反而更醒目; 1:1 验焦时峰值精度让位于跟手, 与相机峰值同理)。
 *  1280 是实测折中: 2048/1600 在弱 CPU 上掩码计算明显超
 *  50ms 预算(见 docs/性能预算.md), 1280 掩码拉伸到屏幕
 *  宽度边缘略糊但描边可读性不受影响。 */
export const OVERLAY_MAX_EDGE = 1280;

/** 峰值颜色: 品红红。emerald 品牌绿在绿叶背景上不可见, 相机峰值
 *  惯例就是红/黄; 这里用偏品红的红, 与过曝纯红、欠曝蓝都可区分。 */
export const PEAKING_RGB: readonly [number, number, number] = [255, 45, 120];
/** 过曝闪烁色: 纯红(与 Lightroom 高光警告一致的心智模型)。 */
export const CLIP_HIGH_RGB: readonly [number, number, number] = [255, 0, 0];
/** 欠曝色: 蓝。 */
export const CLIP_LOW_RGB: readonly [number, number, number] = [40, 90, 255];

export interface OverlayOptions {
  peaking: boolean;
  clipping: boolean;
  /** 梯度阈值(中心差分 |右-左|+|下-上|, 亮度 0–255 尺度)。
   *  太低满屏噪点, 太高只剩最硬的边。默认 28: 合焦边缘梯度
   *  通常上百, 虚焦边缘被摊平到个位数, 分界清晰。 */
  peakingThreshold?: number;
  /** 高光裁切判定: 任一通道 ≥ 此值(默认 250, 留一点余量给
   *  内嵌 JPEG 的压缩振铃, 不把 248 的云误报成死白)。 */
  clipHigh?: number;
  /** 阴影裁切判定: 全部通道 ≤ 此值(默认 6)。 */
  clipLow?: number;
}

export interface OverlayMasks {
  /** 峰值 + 欠曝(静态显示) */
  base: Uint8ClampedArray;
  /** 过曝(周期闪烁层; 无过曝时全透明) */
  blink: Uint8ClampedArray;
  peakingPixels: number;
  clipHighPixels: number;
  clipLowPixels: number;
}

/** 分析尺寸: 长边封顶、保持宽高比、至少 1px。 */
export function overlaySize(
  naturalW: number,
  naturalH: number,
  maxEdge: number = OVERLAY_MAX_EDGE,
): { w: number; h: number } {
  if (naturalW <= 0 || naturalH <= 0) return { w: 0, h: 0 };
  const scale = Math.min(1, maxEdge / Math.max(naturalW, naturalH));
  return {
    w: Math.max(1, Math.round(naturalW * scale)),
    h: Math.max(1, Math.round(naturalH * scale)),
  };
}

/**
 * 计算叠加掩码。
 *
 * 峰值: 中心差分梯度作用于亮度(Rec.601 近似, 整数运算)。
 * 只描梯度超阈值的像素, alpha 随梯度强度增长(弱边半透明、
 * 硬边实心), 这样合焦面从虚焦背景里"浮"出来而不是一片色块。
 * 过曝像素不描峰值(死白区没有细节, 描了是误导), 由闪烁层接管。
 */
export function computeOverlayMasks(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  opts: OverlayOptions,
): OverlayMasks {
  const base = new Uint8ClampedArray(w * h * 4);
  const blink = new Uint8ClampedArray(w * h * 4);
  const out: OverlayMasks = {
    base,
    blink,
    peakingPixels: 0,
    clipHighPixels: 0,
    clipLowPixels: 0,
  };
  if (w <= 0 || h <= 0 || rgba.length < w * h * 4) return out;

  const threshold = opts.peakingThreshold ?? 28;
  const clipHigh = opts.clipHigh ?? 250;
  const clipLow = opts.clipLow ?? 6;

  // 亮度全图预计算(Uint8 一张, 1280×853 约 1MB, 用完即弃;
  // 换来梯度内层零重复乘法)。裁切判定同遍完成并记录,
  // 峰值遍直接查表跳过过曝像素。
  const luma = new Uint8Array(w * h);
  const clipped = opts.clipping ? new Uint8Array(w * h) : null; // 1=过曝 2=欠曝
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    luma[i] = (r * 77 + g * 150 + b * 29) >> 8; // Rec.601 整数近似
    if (clipped) {
      if (r >= clipHigh || g >= clipHigh || b >= clipHigh) clipped[i] = 1;
      else if (r <= clipLow && g <= clipLow && b <= clipLow) clipped[i] = 2;
    }
  }

  if (clipped) {
    for (let i = 0, p = 0; i < w * h; i++, p += 4) {
      if (clipped[i] === 1) {
        blink[p] = CLIP_HIGH_RGB[0];
        blink[p + 1] = CLIP_HIGH_RGB[1];
        blink[p + 2] = CLIP_HIGH_RGB[2];
        blink[p + 3] = 235;
        out.clipHighPixels++;
      } else if (clipped[i] === 2) {
        base[p] = CLIP_LOW_RGB[0];
        base[p + 1] = CLIP_LOW_RGB[1];
        base[p + 2] = CLIP_LOW_RGB[2];
        base[p + 3] = 200;
        out.clipLowPixels++;
      }
    }
  }

  if (opts.peaking && w >= 3 && h >= 3) {
    const [pr, pg, pb] = PEAKING_RGB;
    const alphaLut = new Uint8Array(threshold * 4 + 1);
    for (let g = threshold + 1; g < alphaLut.length; g++) {
      alphaLut[g] = Math.min(255, 90 + ((g - threshold) / (threshold * 3)) * 165);
    }
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (clipped && clipped[i] === 1) continue; // 死白不描峰值
        // 中心差分(4 邻居)而非 Sobel(8 邻居): 峰值描边对梯度
        // 精度不敏感, 实测快约一倍; 抗噪靠阈值+分析降采样兜底。
        const gx = luma[i + 1] - luma[i - 1];
        const gy = luma[i + w] - luma[i - w];
        const grad = (gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy);
        if (grad <= threshold) continue;
        // alpha 查表: 阈值处 90 → 4 倍阈值处 255(表在循环外预计算)
        const alpha = alphaLut[grad > alphaLut.length - 1 ? alphaLut.length - 1 : grad];
        const p = i * 4;
        // 欠曝蓝已占位时峰值覆盖(边缘信息优先于死黑提示)
        base[p] = pr;
        base[p + 1] = pg;
        base[p + 2] = pb;
        base[p + 3] = alpha;
        out.peakingPixels++;
      }
    }
  }
  return out;
}
