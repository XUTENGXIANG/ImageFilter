// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { clampGridCols, gridNavIndex } from "../grid-keyboard";

describe("gridNavIndex 网格键盘算术导航", () => {
  it("上下按列数跳, 左右 ±1, Home/End 首尾", () => {
    // 4 列 × 3 行满格
    expect(gridNavIndex(5, 12, 4, "ArrowDown")).toBe(9);
    expect(gridNavIndex(5, 12, 4, "ArrowUp")).toBe(1);
    expect(gridNavIndex(5, 12, 4, "ArrowLeft")).toBe(4);
    expect(gridNavIndex(5, 12, 4, "ArrowRight")).toBe(6);
    expect(gridNavIndex(5, 12, 4, "Home")).toBe(0);
    expect(gridNavIndex(5, 12, 4, "End")).toBe(11);
  });

  it("首行上/末行下原地不动, 左右不越界", () => {
    expect(gridNavIndex(2, 12, 4, "ArrowUp")).toBe(2);
    expect(gridNavIndex(10, 12, 4, "ArrowDown")).toBe(10);
    expect(gridNavIndex(0, 12, 4, "ArrowLeft")).toBe(0);
    expect(gridNavIndex(11, 12, 4, "ArrowRight")).toBe(11);
  });

  it("末行不满: 下落到最后一张, 已在末行不动", () => {
    // 4 列, 10 张: 末行只有 8,9 两张
    expect(gridNavIndex(6, 10, 4, "ArrowDown")).toBe(9);
    expect(gridNavIndex(7, 10, 4, "ArrowDown")).toBe(9);
    expect(gridNavIndex(9, 10, 4, "ArrowDown")).toBe(9);
    expect(gridNavIndex(4, 10, 4, "ArrowDown")).toBe(8);
  });

  it("列数钳制与非法输入", () => {
    expect(clampGridCols(1)).toBe(2);
    expect(clampGridCols(99)).toBe(8);
    expect(clampGridCols(Number.NaN)).toBe(4);
    expect(gridNavIndex(0, 0, 4, "ArrowDown")).toBe(0);
    expect(gridNavIndex(-1, 10, 4, "ArrowDown")).toBe(-1);
  });
});
