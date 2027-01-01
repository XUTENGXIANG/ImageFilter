// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * 网格键盘导航的落点算术: 网格是固定列数(repeat(cols, 1fr),
 * 见 thumb-size-slider 注入的样式表), 上/下就是 ±cols, 不需要
 * 对全量卡片 getBoundingClientRect 找"视觉行里水平最近的那张"
 * —— 大文件夹几千张卡逐张读布局是按键瞬间的主线程尖峰。
 * 纯函数, 单测钉住边界(末行不满、首/末行原地不动)。
 */

/** 列数钳制: 与 thumb-size-slider 的滑杆范围(2–8, 默认 4)一致 */
export function clampGridCols(raw: number): number {
  if (!Number.isFinite(raw)) return 4;
  return Math.min(8, Math.max(2, Math.round(raw)));
}

/**
 * 方向键/Home/End 的目标索引; 原地不动时返回 index 本身。
 * 下: index+cols; 末行不满且当前列在末行没有对应卡时落到最后一张
 * (与旧"水平最近"在末行的落点一致); 已在末行则不动。
 * 上: index-cols, 首行不动。
 */
export function gridNavIndex(
  index: number,
  length: number,
  cols: number,
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End",
): number {
  if (length <= 0 || index < 0 || index >= length) return index;
  const c = clampGridCols(cols);
  switch (key) {
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowRight":
      return Math.min(length - 1, index + 1);
    case "Home":
      return 0;
    case "End":
      return length - 1;
    case "ArrowUp":
      return index - c >= 0 ? index - c : index;
    case "ArrowDown": {
      if (index + c < length) return index + c;
      const lastRow = Math.floor((length - 1) / c);
      return Math.floor(index / c) < lastRow ? length - 1 : index;
    }
  }
}
