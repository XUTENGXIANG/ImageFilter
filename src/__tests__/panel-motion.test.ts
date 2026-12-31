// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { panelMotionFrame, panelProgress } from "../motion/panel-motion";

describe("panelMotionFrame 四悬浮面板收展呈现", () => {
  it("收起态: 壳与内容全隐, 把手全显, 圆角最圆", () => {
    const f = panelMotionFrame(0);
    expect(f.shellOpacity).toBe(0);
    expect(f.contentOpacity).toBe(0);
    expect(f.handleOpacity).toBe(1);
    expect(f.radiusPx).toBeGreaterThan(16);
    expect(f.shellScale).toBeLessThan(1);
  });

  it("展开态: 壳与内容全显, 把手退场, 圆角落回 16, 无位移", () => {
    const f = panelMotionFrame(1);
    expect(f.shellOpacity).toBe(1);
    expect(f.contentOpacity).toBe(1);
    expect(f.handleOpacity).toBe(0);
    expect(f.radiusPx).toBe(16);
    expect(f.contentOffsetPx).toBe(0);
    expect(f.shellScale).toBe(1);
  });

  it("内容交错: 中途壳已大半显现而内容还在浮现", () => {
    const f = panelMotionFrame(0.5);
    expect(f.shellOpacity).toBeGreaterThan(f.contentOpacity);
    expect(f.contentOffsetPx).toBeGreaterThan(0);
  });

  it("把手与内容不重叠打架: 把手退场后内容才浮现", () => {
    expect(panelMotionFrame(0.45).handleOpacity).toBe(0);
    expect(panelMotionFrame(0.3).contentOpacity).toBe(0);
  });

  it("弹簧过冲 p>1: 缩放保留呼吸感, 其余钳制不溢出", () => {
    const f = panelMotionFrame(1.04);
    expect(f.shellScale).toBeGreaterThan(1);
    expect(f.shellOpacity).toBe(1);
    expect(f.radiusPx).toBe(16);
  });

  it("单调性: p 增大时壳/内容不透明度不回退", () => {
    let prevShell = -1;
    let prevContent = -1;
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const f = panelMotionFrame(p);
      expect(f.shellOpacity).toBeGreaterThanOrEqual(prevShell);
      expect(f.contentOpacity).toBeGreaterThanOrEqual(prevContent);
      prevShell = f.shellOpacity;
      prevContent = f.contentOpacity;
    }
  });
});

describe("panelProgress 尺寸→进度", () => {
  it("左右面板宽度 24↔256", () => {
    expect(panelProgress(24, 24, 256)).toBe(0);
    expect(panelProgress(256, 24, 256)).toBe(1);
    expect(panelProgress(140, 24, 256)).toBeCloseTo(0.5);
  });
  it("上下栏高度 0↔展开高; 退化区间不除零", () => {
    expect(panelProgress(0, 0, 97)).toBe(0);
    expect(panelProgress(97, 0, 97)).toBe(1);
    expect(panelProgress(10, 10, 10)).toBe(1);
  });
});
