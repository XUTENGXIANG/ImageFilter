// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { collapseOuterHeight } from "../components/collapse";

describe("collapseOuterHeight 阴影出血区", () => {
  it("无出血区时外层高度等于内容高度", () => {
    expect(collapseOuterHeight(64, 0)).toBe(64);
    expect(collapseOuterHeight(0, 0)).toBe(0);
  });

  it("有出血区时上下各加一份, 阴影不被 overflow 裁掉", () => {
    expect(collapseOuterHeight(64, 16)).toBe(96);
    // 收起到底: 内容 0, 只剩出血区(配合 margin 负偏移净占位为 0)
    expect(collapseOuterHeight(0, 16)).toBe(32);
  });

  it("弹簧过冲到负高度时钳到 0 再加出血区", () => {
    expect(collapseOuterHeight(-5, 16)).toBe(32);
  });
});
