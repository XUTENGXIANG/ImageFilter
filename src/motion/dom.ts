// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// ═══════════════════════════════════════════════════════════════════
// 小元素动效的 DOM 直写助手: 点按弹跳(pop)与 materialize。
// 纪律:
//  - 只写 transform/opacity, 静止后清掉内联样式, 不留合成层;
//  - 同一元素重复触发时继承当前速度(可打断), 不叠两个弹簧打架;
//  - 全局预算: 同一瞬间最多放行 POP_BUDGET 个, 超出的直接跳过 ——
//    全选/分析流式到达时几百个徽标一起 pop 只会 churn 合成层,
//    那种批量变化本来也不该逐个庆祝;
//  - 一律 decorative: 低帧/减少动效时引擎直接到位。
// 调用方注意: 目标元素不能靠 Tailwind 的 translate/scale 类定位
// (v4 是独立属性, 与这里写的 transform 叠加), 只用于无定位变换的
// 小元素(星、勾选框、徽标、色点、按钮图标)。
// ═══════════════════════════════════════════════════════════════════
import { useEffect, useRef } from "react";
import {
  animateSpring,
  isMotionDegraded,
  MOTION_TUNING,
  type SpringHandle,
} from "./spring";

const handles = new WeakMap<HTMLElement, SpringHandle>();

const POP_BUDGET = 24;
let budgetWindowStart = 0;
let budgetUsed = 0;
function takeBudget(): boolean {
  const now = performance.now();
  if (now - budgetWindowStart > 120) {
    budgetWindowStart = now;
    budgetUsed = 0;
  }
  if (budgetUsed >= POP_BUDGET) return false;
  budgetUsed += 1;
  return true;
}

function clearInline(el: HTMLElement) {
  el.style.transform = "";
  el.style.opacity = "";
}

/**
 * 点按弹跳: 给缩放一个初速冲量, bouncy 弹簧自己荡回来。
 * 连点时速度叠加(越点越弹, 但封顶), 这是手势动量才允许的过冲。
 */
export function popElement(el: HTMLElement | null | undefined, strength = 1) {
  if (!el || isMotionDegraded() || !takeBudget()) return;
  const prev = handles.get(el);
  const velocity = Math.min(14, MOTION_TUNING.popVelocity * strength + (prev && !prev.done ? prev.velocity[0] : 0));
  const from = prev && !prev.done ? prev.value[0] : 1;
  prev?.stop();
  const handle = animateSpring({
    from: [from],
    to: [1],
    config: "bouncy",
    velocity: [velocity],
    restEps: 0.001,
    decorative: true,
    onUpdate: ([s]) => {
      el.style.transform = `scale(${s})`;
    },
    onRest: () => clearInline(el),
  });
  handles.set(el, handle);
}

/**
 * materialize: 元素"长出来"(缩放+淡入), 用于徽标/进度行等
 * 新出现的小元素。已在动的元素不重播(分析结果重复推送时防闪)。
 */
export function materializeElement(
  el: HTMLElement | null | undefined,
  fromScale: number = MOTION_TUNING.materializeFromScale,
) {
  if (!el) return;
  const prev = handles.get(el);
  if (prev && !prev.done) return;
  // 跳过动画 ≠ 保持隐藏: 调用方可能已把元素设成 opacity:0 等淡入
  // (缩略图 onload), 预算超限/低帧降级时直接 return 会让它永久透明
  // —— 2027-01-01 实机 75 张约一半空白卡片就是这么来的(攒批 64 张
  // 同帧 onload, 预算只有 24/120ms)。跳过时清掉内联样式静态显示。
  if (isMotionDegraded() || !takeBudget()) {
    clearInline(el);
    return;
  }
  const handle = animateSpring({
    from: [fromScale, 0],
    to: [1, 1],
    config: ["bouncy", "gentle"],
    restEps: 0.001,
    decorative: true,
    onUpdate: ([s, o]) => {
      el.style.transform = `scale(${s})`;
      el.style.opacity = String(Math.min(1, Math.max(0, o)));
    },
    onRest: () => clearInline(el),
  });
  handles.set(el, handle);
}

/**
 * 值变化时回调(跳过首次渲染): 卡片微交互的统一入口。
 * 首次渲染不播 —— 网格初次挂载几百张卡片一起弹是灾难,
 * 只有"用户在场时发生的变化"才值得庆祝。
 */
export function useOnChange<T>(value: T, cb: (prev: T, next: T) => void) {
  const prevRef = useRef(value);
  const cbRef = useRef(cb);
  cbRef.current = cb;
  useEffect(() => {
    const prev = prevRef.current;
    if (Object.is(prev, value)) return;
    prevRef.current = value;
    cbRef.current(prev, value);
  }, [value]);
}
