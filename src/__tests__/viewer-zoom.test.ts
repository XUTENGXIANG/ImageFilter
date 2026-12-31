// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  anchoredOffset,
  clampOffset,
  clampScale,
  fitScale,
  pixelScale,
  reanchoredOffset,
  rotatedFitScale,
  rotationViewTarget,
  zoomPercent,
} from "../viewer-zoom";

describe("fitScale 适应窗口比例", () => {
  it("以受限的那条边为准", () => {
    // 6000×4000 的图塞进 1500×1000 的布局盒 → 0.25
    expect(fitScale({ w: 1500, h: 1000 }, { w: 6000, h: 4000 })).toBe(0.25);
    // 高度先到顶: 布局盒 1500×500 → 按高算 0.125
    expect(fitScale({ w: 1500, h: 500 }, { w: 6000, h: 4000 })).toBe(0.125);
  });

  it("小图放大适应时比例大于 1", () => {
    expect(fitScale({ w: 1000, h: 1000 }, { w: 500, h: 500 })).toBe(2);
  });

  it("任一尺寸为 0(图未就绪)返回 0", () => {
    expect(fitScale({ w: 0, h: 100 }, { w: 6000, h: 4000 })).toBe(0);
    expect(fitScale({ w: 100, h: 100 }, { w: 0, h: 0 })).toBe(0);
  });
});

describe("pixelScale 1:1 比例", () => {
  it("是 fit 的倒数", () => {
    expect(pixelScale(0.25)).toBe(4);
    expect(pixelScale(2)).toBe(0.5); // 小图 1:1 反而是缩小
  });

  it("夹在 0.2–8 上下限内", () => {
    expect(pixelScale(0.01)).toBe(8); // 超大图到不了真 1:1
    expect(pixelScale(100)).toBe(0.2);
  });

  it("fit 未就绪返回 0", () => {
    expect(pixelScale(0)).toBe(0);
  });
});

describe("anchoredOffset 锚点缩放", () => {
  it("从适应窗口(scale=1)以鼠标为锚放大到 1:1, 鼠标下的图面点不动", () => {
    const anchor = { x: 200, y: -100 };
    const offset = { x: 0, y: 0 };
    const next = anchoredOffset(anchor, offset, 1, 4);
    // 缩放前图面点 p = anchor; 缩放后 4p + offset' 应仍等于 anchor
    expect(4 * anchor.x + next.x).toBe(anchor.x);
    expect(4 * anchor.y + next.y).toBe(anchor.y);
  });

  it("已滚轮缩放到别的倍数再按 Z, 通式仍成立", () => {
    const anchor = { x: 300, y: 50 };
    const offset = { x: -120, y: 40 };
    const scale = 2;
    const k = 4;
    const p = { x: (anchor.x - offset.x) / scale, y: (anchor.y - offset.y) / scale };
    const next = anchoredOffset(anchor, offset, scale, k);
    expect(k * p.x + next.x).toBeCloseTo(anchor.x);
    expect(k * p.y + next.y).toBeCloseTo(anchor.y);
  });

  it("以中心为锚、原本居中 → 仍居中", () => {
    expect(anchoredOffset({ x: 0, y: 0 }, { x: 0, y: 0 }, 1, 4)).toEqual({ x: 0, y: 0 });
  });
});

describe("reanchoredOffset 预览换全解码图", () => {
  it("自然尺寸变大几倍, 锚点到 offset 的距离就放大几倍", () => {
    // 预览 1616 宽 → 全解码 6000 宽, 约 3.71 倍
    const anchor = { x: 100, y: 0 };
    const offset = { x: -50, y: 0 };
    const next = reanchoredOffset(anchor, offset, { x: 6000 / 1616, y: 4000 / 1077 });
    expect(next.x).toBeCloseTo(100 - (6000 / 1616) * 150);
    expect(next.y).toBe(0);
  });
});

describe("clampOffset 平移边界", () => {
  const layout = { w: 1500, h: 1000 };
  const container = { w: 1600, h: 1100 };

  it("放大后最多把图边推到容器边", () => {
    // scale=4 → 显示 6000×4000, x 最多 (6000-1600)/2=2200, y 最多 (4000-1100)/2=1450
    expect(clampOffset({ x: 99999, y: -99999 }, layout, 4, container)).toEqual({ x: 2200, y: -1450 });
    expect(clampOffset({ x: 500, y: -500 }, layout, 4, container)).toEqual({ x: 500, y: -500 });
  });

  it("图比容器小时不许平移(拖不偏)", () => {
    expect(clampOffset({ x: 300, y: 300 }, layout, 1, container)).toEqual({ x: 0, y: 0 });
  });

  it("旋转 90 度时宽高互换", () => {
    // 旋转后显示 1000×1500(scale=1): x 轴图比容器窄归 0, y 轴可移 (1500-1100)/2=200
    expect(clampOffset({ x: 300, y: 300 }, layout, 1, container, 90)).toEqual({ x: 0, y: 200 });
    expect(clampOffset({ x: 300, y: 300 }, layout, 1, container, 270)).toEqual({ x: 0, y: 200 });
    expect(clampOffset({ x: 300, y: 300 }, layout, 1, container, 180)).toEqual({ x: 0, y: 0 });
  });
});

describe("zoomPercent 比例显示", () => {
  it("适应窗口显示 fit 百分比, 1:1 显示 100", () => {
    expect(zoomPercent(1, 0.25)).toBe(25);
    expect(zoomPercent(4, 0.25)).toBe(100);
    expect(zoomPercent(2, 0.25)).toBe(50);
  });

  it("fit 未就绪返回 null(界面只显示'适应')", () => {
    expect(zoomPercent(1, 0)).toBeNull();
  });
});

describe("rotatedFitScale / rotationViewTarget 旋转自适应", () => {
  // 横图布局盒 1500×1000, 容器 1600×1100: 未旋转 scale=1 恰好适应
  const layout = { w: 1500, h: 1000 };
  const container = { w: 1600, h: 1100 };

  it("横转竖: 按容器高/旋转后高再缩一档, 完整显示不溢出", () => {
    const s = rotatedFitScale(layout, container, 90);
    expect(s).toBeCloseTo(1100 / 1500);
    // 旋转后显示尺寸 = 布局盒宽高互换 × s, 两轴都不超容器
    expect(layout.h * s).toBeLessThanOrEqual(container.w);
    expect(layout.w * s).toBeLessThanOrEqual(container.h);
    expect(rotatedFitScale(layout, container, 270)).toBe(s);
    expect(rotatedFitScale(layout, container, -90)).toBe(s);
  });

  it("转回横向/180 度恢复 1; 小图旋转装得下不放大", () => {
    expect(rotatedFitScale(layout, container, 0)).toBe(1);
    expect(rotatedFitScale(layout, container, 180)).toBe(1);
    expect(rotatedFitScale(layout, container, 360)).toBe(1);
    expect(rotatedFitScale({ w: 800, h: 600 }, container, 90)).toBe(1);
    expect(rotatedFitScale({ w: 0, h: 0 }, container, 90)).toBe(1);
  });

  it("未手动操作: 旋转自动 fit 并居中, 转回来恢复适应", () => {
    const toPortrait = rotationViewTarget({
      manual: false, layout, container, rotation: 90, scale: 1, offset: { x: 0, y: 0 },
    });
    expect(toPortrait.scale).toBeCloseTo(1100 / 1500);
    expect(toPortrait.offset).toEqual({ x: 0, y: 0 });
    const back = rotationViewTarget({
      manual: false, layout, container, rotation: 0,
      scale: toPortrait.scale, offset: toPortrait.offset,
    });
    expect(back).toEqual({ scale: 1, offset: { x: 0, y: 0 } });
  });

  it("已手动缩放: 保留倍率, 只把 offset 夹回新朝向边界", () => {
    // 手动放大到 2 倍并平移到右下极限, 旋转 90 后倍率不变;
    // 新朝向显示 2000×3000, offset 边界 x=±200, y=±950
    const view = rotationViewTarget({
      manual: true, layout, container, rotation: 90, scale: 2, offset: { x: 9999, y: 9999 },
    });
    expect(view.scale).toBe(2);
    expect(view.offset).toEqual({ x: 200, y: 950 });
    // offset 本就在新边界内: 原样保留, 画面中心内容不动
    const kept = rotationViewTarget({
      manual: true, layout, container, rotation: 90, scale: 2, offset: { x: 100, y: -300 },
    });
    expect(kept).toEqual({ scale: 2, offset: { x: 100, y: -300 } });
  });

  it("尺寸量不到(图未就绪)原样返回, 不猜", () => {
    const view = rotationViewTarget({
      manual: false, layout: { w: 0, h: 0 }, container, rotation: 90,
      scale: 1, offset: { x: 0, y: 0 },
    });
    expect(view).toEqual({ scale: 1, offset: { x: 0, y: 0 } });
  });
});

describe("clampScale", () => {
  it("夹在 0.2–8", () => {
    expect(clampScale(100)).toBe(8);
    expect(clampScale(0.01)).toBe(0.2);
    expect(clampScale(1.5)).toBe(1.5);
  });
});
