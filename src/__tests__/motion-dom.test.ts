// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// materialize 预算超限回归: 调用方先把元素设 opacity:0 等淡入时,
// 跳过动画必须恢复可见, 不能永久透明(2027-01-01 实机空白缩略图:
// 攒批 64 张同帧 onload, 预算 24/120ms, 超出的卡片全空白)。
import { describe, expect, it } from "vitest";
import { materializeElement } from "../motion/dom";

function fakeEl() {
  return { style: { opacity: "0", transform: "" } } as unknown as HTMLElement;
}

describe("materializeElement 预算超限", () => {
  it("同帧批量触发: 超出预算的元素被恢复可见, 不是留在 opacity:0", () => {
    const els = Array.from({ length: 64 }, fakeEl);
    for (const el of els) materializeElement(el, 0.985);
    const stillHidden = els.filter((el) => el.style.opacity === "0");
    // 预算内(<=24)的在动画中(首帧 opacity:0, 弹簧随后淡入);
    // 超出的必须已清内联样式静态显示。旧实现 64 张全留在 0。
    expect(stillHidden.length).toBeLessThanOrEqual(24);
    expect(els.length - stillHidden.length).toBeGreaterThanOrEqual(40);
  });
});
