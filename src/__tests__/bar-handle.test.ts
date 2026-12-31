// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import { barChevronRotation, barHandleLabelKey, isBarBlankTarget } from "../components/bar-handle";
import zh from "../i18n/zh";
import en from "../i18n/en";

// vitest 是 node 环境, 没有 DOM 的 Element。isBarBlankTarget 只用
// instanceof Element + closest(selector) 两件事, 用最小 stub 顶上:
// 记录收到的 selector, 按构造参数决定 closest 是否命中。
class FakeElement {
  lastSelector: string | null = null;
  constructor(private readonly hit: boolean) {}
  closest(selector: string): FakeElement | null {
    this.lastSelector = selector;
    return this.hit ? this : null;
  }
}
(globalThis as { Element?: unknown }).Element = FakeElement;

function fakeTarget(hit: boolean): FakeElement {
  return new FakeElement(hit);
}

describe("barChevronRotation 把手箭头方向", () => {
  it("顶栏: 展开态指上(收起方向), 收起态指下(展开方向)", () => {
    expect(barChevronRotation("top", true)).toBe(180);
    expect(barChevronRotation("top", false)).toBe(0);
  });

  it("底栏: 展开态指下(收起方向), 收起态指上(展开方向)", () => {
    expect(barChevronRotation("bottom", true)).toBe(0);
    expect(barChevronRotation("bottom", false)).toBe(180);
  });

  it("同一条栏收/展箭头恰好翻转 180°, 两条栏同态方向相反", () => {
    for (const align of ["top", "bottom"] as const) {
      expect(Math.abs(barChevronRotation(align, true) - barChevronRotation(align, false))).toBe(180);
    }
    for (const expanded of [true, false]) {
      expect(barChevronRotation("top", expanded)).not.toBe(barChevronRotation("bottom", expanded));
    }
  });
});

describe("isBarBlankTarget 双击空白守卫", () => {
  it("空白处(closest 无命中)允许收展", () => {
    expect(isBarBlankTarget(fakeTarget(false) as unknown as EventTarget)).toBe(true);
  });

  it("控件上(closest 命中)不收展", () => {
    expect(isBarBlankTarget(fakeTarget(true) as unknown as EventTarget)).toBe(false);
  });

  it("null 与非 Element 目标一律不收展", () => {
    expect(isBarBlankTarget(null)).toBe(false);
    expect(isBarBlankTarget({} as EventTarget)).toBe(false);
    expect(isBarBlankTarget("button" as unknown as EventTarget)).toBe(false);
  });

  it("守卫选择器覆盖全部交互控件(含 label 与显式豁免标记)", () => {
    const target = fakeTarget(false);
    isBarBlankTarget(target as unknown as EventTarget);
    const parts = (target.lastSelector ?? "").split(",").map((s) => s.trim());
    expect(parts).toEqual([
      "button",
      "select",
      "input",
      "textarea",
      "label",
      "a",
      "[role='button']",
      "[role='slider']",
      "[data-bar-no-toggle]",
    ]);
  });
});

describe("barHandleLabelKey 把手 aria 文案键", () => {
  it("四种组合各给各的键, 两条栏分得清", () => {
    expect(barHandleLabelKey("top", true)).toBe("bars.collapseTop");
    expect(barHandleLabelKey("top", false)).toBe("bars.expandTop");
    expect(barHandleLabelKey("bottom", true)).toBe("bars.collapseBottom");
    expect(barHandleLabelKey("bottom", false)).toBe("bars.expandBottom");
  });

  it("四个键在中英文都存在且非空", () => {
    for (const align of ["top", "bottom"] as const) {
      for (const expanded of [true, false]) {
        const leaf = barHandleLabelKey(align, expanded).replace("bars.", "");
        const zhLabel = (zh.bars as Record<string, string>)[leaf];
        const enLabel = (en.bars as Record<string, string>)[leaf];
        expect(typeof zhLabel).toBe("string");
        expect(zhLabel.length).toBeGreaterThan(0);
        expect(typeof enLabel).toBe("string");
        expect(enLabel.length).toBeGreaterThan(0);
      }
    }
  });
});
