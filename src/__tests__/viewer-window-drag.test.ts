// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { windowDragAction } from "../viewer-window-drag";

describe("windowDragAction 查看器胶囊空白区拖窗口", () => {
  it("左键单击空白区 → 拖窗口", () => {
    expect(windowDragAction({ button: 0, detail: 1, onControl: false })).toBe("drag");
  });

  it("左键双击空白区 → 最大化切换(与标题栏一致)", () => {
    expect(windowDragAction({ button: 0, detail: 2, onControl: false })).toBe("toggle-maximize");
  });

  it("点中按钮/星级等控件 → 不拖, 控件自己响应", () => {
    expect(windowDragAction({ button: 0, detail: 1, onControl: true })).toBeNull();
    expect(windowDragAction({ button: 0, detail: 2, onControl: true })).toBeNull();
  });

  it("右键/中键空白区 → 不拖", () => {
    expect(windowDragAction({ button: 2, detail: 1, onControl: false })).toBeNull();
    expect(windowDragAction({ button: 1, detail: 1, onControl: false })).toBeNull();
  });
});
