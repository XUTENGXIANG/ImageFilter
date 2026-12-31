// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  closingClickAction,
  chromeHideTransition,
  chromePresentationSync,
  type ChromeHideEvent,
  type ChromeHideState,
} from "../motion/viewer-state";

describe("closingClickAction 关闭 morph 中途点击", () => {
  const base = {
    clickedPath: "b.jpg",
    clickedIndex: 1,
    clickedIsVideo: false,
    currentPath: "a.jpg",
    onCurrentImage: false,
  };

  it("点中另一张卡 → 打开新点的那张(不是原图)", () => {
    expect(closingClickAction(base)).toEqual({ type: "open", index: 1 });
  });

  it("点中当前图可见矩形 → 反悔, 即使矩形底下压着别的卡", () => {
    expect(closingClickAction({ ...base, onCurrentImage: true }))
      .toEqual({ type: "reverse-close" });
  });

  it("点中同一张卡/空白/视频卡 → 反悔, 不打开", () => {
    expect(closingClickAction({ ...base, clickedPath: "a.jpg", clickedIndex: 0 }))
      .toEqual({ type: "reverse-close" });
    expect(closingClickAction({ ...base, clickedPath: null, clickedIndex: -1 }))
      .toEqual({ type: "reverse-close" });
    expect(closingClickAction({ ...base, clickedIsVideo: true }))
      .toEqual({ type: "reverse-close" });
  });

  it("连点不串图: 每次按当下命中的卡改道", () => {
    // 关闭 A 时点 B → 打开 B; 再关闭 B 时点 C → 打开 C; 关闭 C 时点 A → 打开 A
    const seq: [string, string, number][] = [
      ["a.jpg", "b.jpg", 1],
      ["b.jpg", "c.jpg", 2],
      ["c.jpg", "a.jpg", 0],
    ];
    for (const [currentPath, clickedPath, clickedIndex] of seq) {
      expect(closingClickAction({ ...base, currentPath, clickedPath, clickedIndex }))
        .toEqual({ type: "open", index: clickedIndex });
    }
  });
});

describe("chromeHideTransition 控制层显隐", () => {
  const shown: ChromeHideState = { visible: true, hovering: false, focused: false };
  const hidden: ChromeHideState = { visible: false, hovering: false, focused: false };
  const run = (s: ChromeHideState, ...events: ChromeHideEvent[]) =>
    events.reduce((acc, e) => chromeHideTransition(acc, e).state, s);

  it("静止计时到点收起; 移动/边缘/键盘都能唤醒并重新计时", () => {
    expect(chromeHideTransition(shown, "timeout").state.visible).toBe(false);
    for (const wake of ["move", "edge", "key"] as const) {
      const t = chromeHideTransition(hidden, wake);
      expect(t.state.visible).toBe(true);
      expect(t.armTimer).toBe(true);
    }
  });

  it("悬停控制层/翻页按钮时暂停计时, 鼠标不动也不消失", () => {
    const hovered = chromeHideTransition(shown, "enter");
    expect(hovered.state).toEqual({ visible: true, hovering: true, focused: false });
    expect(hovered.disarmTimer).toBe(true);
    // 停在按钮上时 move 照样冒泡: 不许重新武装隐藏计时
    const moved = chromeHideTransition(hovered.state, "move");
    expect(moved.armTimer).toBe(false);
    expect(moved.disarmTimer).toBe(true);
    // 计时器竞态迟到: 钉住状态优先, 不在指针底下消失
    expect(chromeHideTransition(hovered.state, "timeout").state.visible).toBe(true);
  });

  it("移开后重新计时, 到点收起", () => {
    const left = chromeHideTransition({ ...shown, hovering: true }, "leave");
    expect(left.state.visible).toBe(true);
    expect(left.armTimer).toBe(true);
    expect(run(left.state, "timeout").visible).toBe(false);
  });

  it("键盘焦点钉住, 失焦重新计时; 焦点与悬停互不误放", () => {
    const focused = chromeHideTransition(hidden, "focus");
    expect(focused.state.visible).toBe(true);
    expect(focused.disarmTimer).toBe(true);
    expect(chromeHideTransition(focused.state, "timeout").state.visible).toBe(true);
    // 焦点在、鼠标移开: 仍钉住不计时
    const both = run(shown, "enter", "focus");
    const left = chromeHideTransition(both, "leave");
    expect(left.armTimer).toBe(false);
    // 鼠标在、焦点离开: 仍钉住
    const blurred = chromeHideTransition(both, "blur");
    expect(blurred.armTimer).toBe(false);
    // 两者都离开才重新计时
    expect(run(both, "leave", "blur")).toEqual(shown);
    expect(chromeHideTransition(run(both, "leave"), "blur").armTimer).toBe(true);
  });

  it("拖照片立即收起让路, 松手(move)唤醒", () => {
    const gesture = chromeHideTransition(shown, "gesture");
    expect(gesture.state.visible).toBe(false);
    expect(gesture.armTimer).toBe(false);
    expect(gesture.disarmTimer).toBe(true);
    expect(run(gesture.state, "move").visible).toBe(true);
  });

  it("收一半反悔: timeout 后立刻唤醒, 目标态直接翻回显示", () => {
    // 组件侧弹簧 retarget 继承速度; 状态机只需保证目标态无中间态卡死
    expect(run(shown, "timeout", "edge").visible).toBe(true);
    expect(run(shown, "timeout", "key", "timeout").visible).toBe(false);
  });

  it("切图后 mousemove 唤醒: hidden 经 move 必回 visible 并武装计时", () => {
    // 按钮/方向键/评分自动前进切图后控制层可能已收起, 随后移动鼠标
    for (const wake of ["move", "edge", "key"] as const) {
      const afterSwitch = run(shown, "timeout"); // 切图后静止收起
      const woken = chromeHideTransition(afterSwitch, wake);
      expect(woken.state.visible).toBe(true);
      expect(woken.armTimer).toBe(true);
    }
  });
});

describe("chromePresentationSync 呈现值对账(防卡死隐藏)", () => {
  it("逻辑已显示但呈现值卡在 0 且弹簧已停: 必须重新驱动到 1", () => {
    // 实机 bug: 弹簧复用 retarget 后落定回调写旧目标 0, visible=true
    // 却呈现 0; 后续 mousemove 不翻转 visible, 只靠翻转驱动永远不恢复
    expect(chromePresentationSync(true, 1, 0, true)).toBe(1);
  });

  it("逻辑已隐藏但呈现值卡在 1: 驱动到 0", () => {
    expect(chromePresentationSync(false, 0, 1, true)).toBe(0);
  });

  it("弹簧目标与逻辑不一致: 按逻辑目标驱动(切图/旋转/缩放后同理)", () => {
    expect(chromePresentationSync(true, 0, 0.4, false)).toBe(1);
    expect(chromePresentationSync(false, 1, 0.6, false)).toBe(0);
  });

  it("动画进行中目标一致不重复驱动; 已落定一致不驱动", () => {
    expect(chromePresentationSync(true, 1, 0.4, false)).toBeNull();
    expect(chromePresentationSync(true, 1, 1, true)).toBeNull();
    expect(chromePresentationSync(false, 0, 0, true)).toBeNull();
  });
});
