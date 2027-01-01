// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 查看器控制胶囊空白区拖窗口的判定(纯逻辑, 可单测)。
// 为什么不用 data-tauri-drag-region: 该属性只认被点中的元素本身,
// 胶囊内层容器/文件名 span 盖住空白区时点击落不到外层, 拖不动
// (2027-01-01 实机反馈)。改手动 startDragging 后整块胶囊除控件外
// 都能拖, 双击最大化与标题栏一致。

export type WindowDragAction = "drag" | "toggle-maximize" | null;

export function windowDragAction(input: {
  button: number;
  detail: number;
  onControl: boolean;
}): WindowDragAction {
  if (input.onControl) return null;
  if (input.button !== 0) return null;
  return input.detail >= 2 ? "toggle-maximize" : "drag";
}

/** 点中按钮/输入框等控件时不拖窗口, 让控件自己响应。 */
export function isWindowDragControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("button, input, select, textarea, a, [data-no-window-drag]") !== null
  );
}
