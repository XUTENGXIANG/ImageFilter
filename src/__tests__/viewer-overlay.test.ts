// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  computeOverlayMasks,
  overlayKey,
  overlaySize,
  OverlayGate,
  PEAKING_RGB,
  CLIP_HIGH_RGB,
  CLIP_LOW_RGB,
} from "../viewer-overlay";

describe("OverlayGate 切图不串掩膜", () => {
  it("换图: 已上屏旧掩膜要求立即清除, 旧计算结果作废", () => {
    const gate = new OverlayGate();
    const a = gate.request(overlayKey("a.jpg", true, false));
    expect(a.clear).toBe(false);
    expect(gate.markPainted(a.gen, overlayKey("a.jpg", true, false))).toBe(true);
    expect(gate.hasPaintedMask).toBe(true);
    // 切到 B: 旧掩膜必须清, 新掩膜算完前不显示旧的
    const b = gate.request(overlayKey("b.jpg", true, false));
    expect(b.clear).toBe(true);
    expect(gate.hasPaintedMask).toBe(false);
    // A 的迟到计算不许盖回 B
    expect(gate.isCurrent(a.gen)).toBe(false);
    expect(gate.markPainted(a.gen, overlayKey("a.jpg", true, false))).toBe(false);
    expect(gate.markPainted(b.gen, overlayKey("b.jpg", true, false))).toBe(true);
  });

  it("切图瞬间 invalidate: 令牌作废, 闪烁层无已上屏掩膜可翻", () => {
    const gate = new OverlayGate();
    const a = gate.request(overlayKey("a.jpg", false, true));
    gate.markPainted(a.gen, overlayKey("a.jpg", false, true));
    gate.invalidate(); // navigateTo 切图瞬间
    expect(gate.isCurrent(a.gen)).toBe(false);
    expect(gate.hasPaintedMask).toBe(false);
    // 新图 src 到达后 request: canvas 已由 invalidate 路径清掉, 不重复要求
    const b = gate.request(overlayKey("b.jpg", false, true));
    expect(b.clear).toBe(false);
    expect(gate.isCurrent(b.gen)).toBe(true);
  });

  it("同图换高清源/同开关重算不清掩膜; 改开关组合要清", () => {
    const gate = new OverlayGate();
    const first = gate.request(overlayKey("a.jpg", true, false));
    gate.markPainted(first.gen, overlayKey("a.jpg", true, false));
    // 内嵌预览 → 全解码: key 不变, 旧掩膜仍对齐, 不闪断
    const upgrade = gate.request(overlayKey("a.jpg", true, false));
    expect(upgrade.clear).toBe(false);
    expect(gate.hasPaintedMask).toBe(true);
    // 再打开裁切警告: 旧掩膜缺裁切层, 必须清掉重算
    const toggled = gate.request(overlayKey("a.jpg", true, true));
    expect(toggled.clear).toBe(true);
  });

  it("快速连翻 A→B→A: 只有最后一次请求能登记上屏", () => {
    const gate = new OverlayGate();
    const g1 = gate.request(overlayKey("a.jpg", true, true));
    const g2 = gate.request(overlayKey("b.jpg", true, true));
    const g3 = gate.request(overlayKey("a.jpg", true, true));
    expect(gate.markPainted(g1.gen, overlayKey("a.jpg", true, true))).toBe(false);
    expect(gate.markPainted(g2.gen, overlayKey("b.jpg", true, true))).toBe(false);
    expect(gate.markPainted(g3.gen, overlayKey("a.jpg", true, true))).toBe(true);
  });
});

function makeImage(w: number, h: number, fill: (x: number, y: number) => [number, number, number]) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const p = (y * w + x) * 4;
      rgba[p] = r;
      rgba[p + 1] = g;
      rgba[p + 2] = b;
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

describe("overlaySize", () => {
  it("长边封顶且保持宽高比", () => {
    expect(overlaySize(6000, 4000)).toEqual({ w: 1280, h: 853 });
    expect(overlaySize(4000, 6000)).toEqual({ w: 853, h: 1280 });
  });
  it("小图不放大, 非法尺寸归零", () => {
    expect(overlaySize(800, 600)).toEqual({ w: 800, h: 600 });
    expect(overlaySize(0, 600)).toEqual({ w: 0, h: 0 });
  });
});

describe("computeOverlayMasks 焦点峰值", () => {
  it("硬边缘被描出, 平坦区干净", () => {
    // 左半黑右半白: x=31/32 处是硬边, 其余平坦
    const rgba = makeImage(64, 64, (x) => (x < 32 ? [20, 20, 20] : [220, 220, 220]));
    const m = computeOverlayMasks(rgba, 64, 64, { peaking: true, clipping: false });
    expect(m.peakingPixels).toBeGreaterThan(0);
    // 边缘列有峰值色
    const pEdge = (32 * 64 + 31) * 4;
    expect([m.base[pEdge], m.base[pEdge + 1], m.base[pEdge + 2]]).toEqual([...PEAKING_RGB]);
    expect(m.base[pEdge + 3]).toBeGreaterThan(0);
    // 平坦区中心透明
    const pFlat = (32 * 64 + 8) * 4;
    expect(m.base[pFlat + 3]).toBe(0);
    // 峰值只出现在边缘附近几列, 不是满屏
    expect(m.peakingPixels).toBeLessThan(64 * 6);
  });

  it("虚焦渐变不描(梯度摊平低于阈值)", () => {
    // 64px 内从 20 线性渐变到 220: 每像素梯度约 3, Sobel 和远低于阈值
    const rgba = makeImage(64, 64, (x) => {
      const v = 20 + Math.round((x / 63) * 200);
      return [v, v, v];
    });
    const m = computeOverlayMasks(rgba, 64, 64, { peaking: true, clipping: false });
    expect(m.peakingPixels).toBe(0);
  });

  it("关峰值时不描边", () => {
    const rgba = makeImage(64, 64, (x) => (x < 32 ? [0, 0, 0] : [255, 255, 255]));
    const m = computeOverlayMasks(rgba, 64, 64, { peaking: false, clipping: false });
    expect(m.peakingPixels).toBe(0);
    expect(m.base.every((v) => v === 0)).toBe(true);
  });
});

describe("computeOverlayMasks 裁切警告", () => {
  it("过曝进闪烁层(红), 欠曝进静态层(蓝), 中间调干净", () => {
    const rgba = makeImage(30, 10, (x) =>
      x < 10 ? [255, 255, 255] : x < 20 ? [2, 2, 2] : [128, 128, 128],
    );
    const m = computeOverlayMasks(rgba, 30, 10, { peaking: false, clipping: true });
    expect(m.clipHighPixels).toBe(100);
    expect(m.clipLowPixels).toBe(100);
    const pHigh = (5 * 30 + 5) * 4;
    expect([m.blink[pHigh], m.blink[pHigh + 1], m.blink[pHigh + 2]]).toEqual([...CLIP_HIGH_RGB]);
    expect(m.blink[pHigh + 3]).toBeGreaterThan(0);
    const pLow = (5 * 30 + 15) * 4;
    expect([m.base[pLow], m.base[pLow + 1], m.base[pLow + 2]]).toEqual([...CLIP_LOW_RGB]);
    const pMid = (5 * 30 + 25) * 4;
    expect(m.base[pMid + 3]).toBe(0);
    expect(m.blink[pMid + 3]).toBe(0);
  });

  it("单通道爆掉也算过曝(红花瓣死红), 单通道黑不算欠曝", () => {
    const rgba = makeImage(4, 4, (x) => (x < 2 ? [255, 30, 30] : [0, 80, 80]));
    const m = computeOverlayMasks(rgba, 4, 4, { peaking: false, clipping: true });
    expect(m.clipHighPixels).toBe(8);
    expect(m.clipLowPixels).toBe(0);
  });

  it("过曝区不描峰值(死白无细节)", () => {
    const rgba = makeImage(64, 64, (x) => (x < 32 ? [255, 255, 255] : [100, 100, 100]));
    const m = computeOverlayMasks(rgba, 64, 64, { peaking: true, clipping: true });
    // 白区内部与紧邻边缘的过曝像素不应有峰值色
    const pWhite = (32 * 64 + 31) * 4;
    expect([m.base[pWhite], m.base[pWhite + 1], m.base[pWhite + 2]]).not.toEqual([...PEAKING_RGB]);
    expect(m.clipHighPixels).toBe(32 * 64);
  });

  it("非法输入返回空掩码不抛", () => {
    const m = computeOverlayMasks(new Uint8ClampedArray(4), 100, 100, {
      peaking: true,
      clipping: true,
    });
    expect(m.peakingPixels).toBe(0);
    expect(m.clipHighPixels).toBe(0);
  });
});
