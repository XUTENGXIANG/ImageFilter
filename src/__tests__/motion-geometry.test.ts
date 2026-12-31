// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  containRect,
  edgeSpringConfigs,
  flipDelta,
  growScale,
  interpRect,
  morphChrome,
  navigationDirection,
  rectChanged,
  shouldSnapMorph,
  smoothstep,
  sourceRect,
  toastTransform,
  wheelZoomFactor,
} from "../motion/geometry";
import { MOTION_TUNING } from "../motion/spring";
import { panBounds } from "../viewer-zoom";

describe("containRect / sourceRect 共享元素几何", () => {
  it("横图塞进方形格子上下留边", () => {
    expect(containRect({ x: 0, y: 0, w: 200, h: 200 }, 2)).toEqual({
      x: 0, y: 50, w: 200, h: 100,
    });
  });

  it("自然尺寸上限: 小图不放大到容器", () => {
    const r = containRect({ x: 0, y: 0, w: 1600, h: 900 }, 4 / 3, 800, 600);
    expect(r).toEqual({ x: 400, y: 150, w: 800, h: 600 });
  });

  it("aspect 非法退回容器, 不产生 NaN", () => {
    expect(containRect({ x: 1, y: 2, w: 3, h: 4 }, 0)).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    expect(containRect({ x: 1, y: 2, w: 3, h: 4 }, NaN).w).toBe(3);
  });

  it("fill 起点是整格, fit 起点是留边矩形", () => {
    const card = { x: 10, y: 10, w: 200, h: 200 };
    expect(sourceRect(card, 2, "fill")).toEqual(card);
    expect(sourceRect(card, 2, "fit")).toEqual({ x: 10, y: 60, w: 200, h: 100 });
  });

  it("interpRect 端点精确, 过冲不产生负尺寸", () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    const b = { x: 50, y: 20, w: 400, h: 200 };
    expect(interpRect(a, b, 0)).toEqual(a);
    expect(interpRect(a, b, 1)).toEqual(b);
    expect(interpRect(a, b, -2).w).toBeGreaterThanOrEqual(1);
  });
});

describe("edgeSpringConfigs 前导/后随边", () => {
  const from = { x: 0, y: 0, w: 100, h: 100 };
  it("向右移: 右边 lead(stiff) 左边 trail(gentle)", () => {
    const [l, , r] = edgeSpringConfigs(from, { x: 200, y: 0, w: 100, h: 100 });
    expect(r).toBe(MOTION_TUNING.morphLead);
    expect(l).toBe(MOTION_TUNING.morphTrail);
  });
  it("向左上移: 左/上 lead", () => {
    const [l, t, r, b] = edgeSpringConfigs(
      { x: 200, y: 200, w: 100, h: 100 },
      { x: 0, y: 0, w: 100, h: 100 },
    );
    expect(l).toBe(MOTION_TUNING.morphLead);
    expect(t).toBe(MOTION_TUNING.morphLead);
    expect(r).toBe(MOTION_TUNING.morphTrail);
    expect(b).toBe(MOTION_TUNING.morphTrail);
  });
  it("原地缩放(筛选后同格变大): 无方向, 全 trail 不拉伸", () => {
    const cfgs = edgeSpringConfigs(from, { x: -50, y: -50, w: 200, h: 200 });
    expect(cfgs.every((c) => c === MOTION_TUNING.morphTrail)).toBe(true);
  });
});

describe("shouldSnapMorph / flipDelta / navigationDirection", () => {
  it("近距离 morph, 跨屏瞬移", () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    expect(shouldSnapMorph(a, { x: 300, y: 0, w: 100, h: 100 }, 800)).toBe(false);
    expect(shouldSnapMorph(a, { x: 0, y: 2000, w: 100, h: 100 }, 800)).toBe(true);
  });
  it("flipDelta 是旧减新", () => {
    expect(flipDelta({ x: 10, y: 90, w: 5, h: 5 }, { x: 30, y: 40, w: 5, h: 5 }))
      .toEqual({ x: -20, y: 50 });
  });
  it("rectChanged: 列数变化后选中卡新旧矩形必判变(选中框重贴)", () => {
    // 4 列时选中第 3 张的框, 切 5 列后卡变小且位置左移
    const before = { x: 620, y: 0, w: 300, h: 300 };
    const after = { x: 480, y: 0, w: 232, h: 232 };
    expect(rectChanged(before, after)).toBe(true);
    expect(rectChanged(after, { ...after })).toBe(false);
    expect(rectChanged(null, after)).toBe(true);
    // 亚像素抖动不触发重贴
    expect(rectChanged(after, { ...after, x: after.x + 0.3 })).toBe(false);
  });
  it("回卷切图方向听显式值, 不听索引差", () => {
    expect(navigationDirection(9, 0, 1)).toBe(1);
    expect(navigationDirection(0, 9, -1)).toBe(-1);
    expect(navigationDirection(3, 7)).toBe(1);
    expect(navigationDirection(3, 3)).toBe(0);
  });
});

describe("wheelZoomFactor 连续滚轮", () => {
  it("一格(deltaY=-100)恰好旧手感 ×1.15", () => {
    expect(wheelZoomFactor(-100)).toBeCloseTo(1.15, 10);
    expect(wheelZoomFactor(100)).toBeCloseTo(1 / 1.15, 10);
  });
  it("触控板小 delta 等比缩小, 两次半格 = 一格", () => {
    expect(wheelZoomFactor(-50) ** 2).toBeCloseTo(1.15, 10);
    expect(wheelZoomFactor(0)).toBe(1);
  });
  it("行模式与封顶", () => {
    expect(wheelZoomFactor(-3, 1)).toBeCloseTo(wheelZoomFactor(-99), 10);
    expect(wheelZoomFactor(-100000)).toBeCloseTo(1.6, 10);
  });
});

describe("toastTransform / morphChrome / growScale", () => {
  it("toast p=0 拉伸压扁且透明, p=1 归位", () => {
    const t0 = toastTransform(0);
    expect(t0.opacity).toBe(0);
    expect(t0.scaleX).toBeCloseTo(MOTION_TUNING.toastStretchX);
    expect(t0.scaleY).toBeCloseTo(MOTION_TUNING.toastStretchY);
    expect(toastTransform(1)).toEqual({ opacity: 1, translateY: 0, scaleX: 1, scaleY: 1 });
  });
  it("toast 过冲段反向 squash", () => {
    expect(toastTransform(1.1).scaleX).toBeLessThan(1);
    expect(toastTransform(1.1).scaleY).toBeGreaterThan(1);
  });
  it("chrome 错峰: 黑底先于舞台, 工具栏最后", () => {
    expect(morphChrome(0)).toEqual({ backdrop: 0, stage: 0, chrome: 0 });
    expect(morphChrome(1)).toEqual({ backdrop: 1, stage: 1, chrome: 1 });
    const mid = morphChrome(0.6);
    expect(mid.backdrop).toBeGreaterThan(0.8);
    expect(mid.stage).toBe(0);
    expect(mid.chrome).toBeGreaterThan(0);
    expect(mid.chrome).toBeLessThan(0.2);
  });
  it("smoothstep / growScale 边界", () => {
    expect(smoothstep(-1, 0, 1)).toBe(0);
    expect(smoothstep(2, 0, 1)).toBe(1);
    expect(growScale(0)).toBeCloseTo(MOTION_TUNING.dialogFromScale);
    expect(growScale(1)).toBe(1);
    expect(growScale(3)).toBeLessThanOrEqual(1.02);
  });
});

describe("panBounds 与 clampOffset 同源", () => {
  it("放大两倍的图边界为溢出部分一半", () => {
    expect(panBounds({ w: 1000, h: 500 }, 2, { w: 1000, h: 500 }))
      .toEqual({ maxX: 500, maxY: 250 });
  });
  it("图比容器小不许平移; 旋转 90° 宽高互换", () => {
    expect(panBounds({ w: 500, h: 500 }, 1, { w: 1000, h: 500 }))
      .toEqual({ maxX: 0, maxY: 0 });
    expect(panBounds({ w: 1000, h: 500 }, 1, { w: 600, h: 600 }, 90))
      .toEqual({ maxX: 0, maxY: 200 });
  });
});
