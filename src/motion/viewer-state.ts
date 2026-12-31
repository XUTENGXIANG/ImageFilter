// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 查看器交互状态机(纯函数, 可单测): 关闭 morph 中途点击的去向、
// 上/下一页按钮自动隐藏的计时规则。组件只负责把事件喂进来、
// 按返回的动作操作 DOM/弹簧/定时器 —— 规则错了在单测里就能看出来。
//
// 背景(实机问题 1): 关闭 morph 期间查看器仍是 fixed inset-0 全屏层,
// 网格卡片在它底下透出来。用户点另一张卡, 点击实际落在查看器上,
// 旧逻辑一律当"反悔关闭"把原图长回来。正确去向取决于点中了什么:
// 点中别的卡 = 打开那张(打断关闭), 点中当前图/空白/同一张 = 反悔。

export type ClosingClickAction =
  | { type: "open"; index: number }
  | { type: "reverse-close" };

export interface ClosingClickInput {
  /** 点击点正下方(穿过查看器层)命中的网格卡片路径, 没命中为 null */
  clickedPath: string | null;
  /** clickedPath 在当前照片列表中的索引, 没命中为 -1 */
  clickedIndex: number;
  /** 点中的是视频卡: 查看器不支持视频, 不能打开 */
  clickedIsVideo: boolean;
  /** 正在关闭的当前照片路径 */
  currentPath: string | null;
  /** 点击点落在当前图(克隆图/舞台图)的可见矩形内:
   *  那是"点图反悔"的既有手势, 即使矩形底下压着别的卡也不算点中别的图 */
  onCurrentImage: boolean;
}

export function closingClickAction(input: ClosingClickInput): ClosingClickAction {
  if (input.onCurrentImage) return { type: "reverse-close" };
  if (!input.clickedPath || input.clickedIndex < 0 || input.clickedIsVideo) {
    return { type: "reverse-close" };
  }
  if (input.clickedPath === input.currentPath) return { type: "reverse-close" };
  return { type: "open", index: input.clickedIndex };
}

// ── 查看器控制层显隐(上下控制栏 + 翻页按钮统一一套) ────────────
// 旧逻辑的问题: 只有翻页按钮会自动隐藏(只看 mousemove, 鼠标停在
// 按钮上不动时按钮在指针底下消失且 pointer-events 一并关掉, 点不了
// —— 实机问题 2), 上下控制栏则永久占着布局高度、只在 morph 时
// 淡入淡出, 两套规则互不相干, 收展显得突兀。
// 新规则: 一套状态机管全部控制层。鼠标移动/靠近上下边缘/键盘操作
// 唤醒, 静止计时收起; 指针停在任一控制栏或翻页按钮上、或键盘焦点
// 在其上时暂停计时(不许在指针/焦点底下消失), 移开/失焦重新计时;
// 拖拽平移照片时立即收起让路, 松手唤醒。显隐动画由组件用弹簧
// 驱动呈现值, 本状态机只决定目标态与计时器动作, 中途反悔
// (收一半又唤醒)只是改目标, 弹簧速度连续、无跳变。

export interface ChromeHideState {
  visible: boolean;
  hovering: boolean;
  focused: boolean;
}

export type ChromeHideEvent =
  | "move"     // 鼠标移动
  | "edge"     // 鼠标靠近上下边缘
  | "key"      // 键盘操作(翻页/评分/缩放/旋转…)
  | "enter"    // 指针进入控制栏/翻页按钮
  | "leave"    // 指针离开
  | "focus"    // 键盘焦点落到控制层控件
  | "blur"     // 焦点离开
  | "gesture"  // 开始拖拽平移照片: 立即收起让路
  | "timeout"; // 静止计时到点

export interface ChromeHideTransition {
  state: ChromeHideState;
  /** 重新武装隐藏定时器(组件负责 clearTimeout 后 setTimeout) */
  armTimer: boolean;
  /** 取消隐藏定时器 */
  disarmTimer: boolean;
}

/**
 * 呈现值与逻辑目标对账: 返回需要把弹簧驱动到的目标, 已一致返回 null。
 * 不能只在 visible 翻转时驱动弹簧 —— 一旦呈现值与逻辑态脱节
 * (如弹簧落定回调写了旧目标), visible 已是 true 时后续 mousemove
 * 不再翻转, 控制层会永久卡在隐藏呈现值。每次事件都对账即可自愈:
 * 目标不一致必驱动; 目标一致但弹簧已停且呈现值没到位也驱动。
 */
export function chromePresentationSync(
  visible: boolean,
  springTarget: number,
  present: number,
  springDone: boolean,
): 0 | 1 | null {
  const desired = visible ? 1 : 0;
  if (springTarget !== desired) return desired;
  if (springDone && Math.abs(present - desired) > 0.001) return desired;
  return null;
}

export function chromeHideTransition(state: ChromeHideState, event: ChromeHideEvent): ChromeHideTransition {
  const pinned = state.hovering || state.focused;
  switch (event) {
    case "move":
    case "edge":
    case "key":
      // 唤醒必显示并重新计时; 停在控制层上时移动事件照样冒泡到
      // 根节点, 不能因为它又把隐藏计时武装上
      return {
        state: { ...state, visible: true },
        armTimer: !pinned,
        disarmTimer: pinned,
      };
    case "gesture":
      // 拖照片时控制层让路: 立即收起且不计时, 松手由 move 唤醒。
      // hovering/focused 标记保留, 松手后计时规则照常。
      return {
        state: { ...state, visible: false },
        armTimer: false,
        disarmTimer: true,
      };
    case "enter":
      return {
        state: { ...state, visible: true, hovering: true },
        armTimer: false,
        disarmTimer: true,
      };
    case "leave": {
      const next = { ...state, hovering: false };
      return { state: next, armTimer: !next.focused, disarmTimer: next.focused };
    }
    case "focus":
      return {
        state: { ...state, visible: true, focused: true },
        armTimer: false,
        disarmTimer: true,
      };
    case "blur": {
      const next = { ...state, focused: false };
      return { state: next, armTimer: !next.hovering, disarmTimer: next.hovering };
    }
    case "timeout":
      // 防御: 计时器与 hover/focus 竞态时, 钉住状态优先, 不许在指针底下消失
      if (pinned) return { state: { ...state, visible: true }, armTimer: false, disarmTimer: true };
      return { state: { ...state, visible: false }, armTimer: false, disarmTimer: false };
  }
}
