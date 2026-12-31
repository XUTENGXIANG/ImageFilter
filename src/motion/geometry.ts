// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// ═══════════════════════════════════════════════════════════════════
// 动效几何(纯函数, 可单测): morph 矩形插值、选中框四边弹簧分配、
// FLIP 位移、切图方向、滚轮缩放因子、toast 形变、查看器 chrome 错峰。
// 组件只负责把这里算出的数写进 DOM(transform/opacity), 不在这里
// 碰 DOM —— 几何错了在单测里就能看出来, 不用开真机猜。
// ═══════════════════════════════════════════════════════════════════
import { MOTION_TUNING, type SpringConfig } from "./spring";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;

/** smoothstep: 把进度 p 在 [edge0, edge1] 段内压成 0→1(错峰浮现用) */
export function smoothstep(p: number, edge0: number, edge1: number): number {
  if (edge1 <= edge0) return p >= edge1 ? 1 : 0;
  const t = clamp01((p - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * contain 矩形: 以 aspect=w/h 的内容完整塞进 container 时占的矩形(居中)。
 * maxW/maxH 是内容自然尺寸上限 —— 小图在查看器里按自然尺寸显示
 * (max-w-full 只缩不放), morph 目标必须与它一致, 否则交接时跳一截。
 * aspect 非法时退回 container 本身(宁可整块 morph, 不要 NaN)。
 */
export function containRect(
  container: Rect,
  aspect: number,
  maxW = Infinity,
  maxH = Infinity,
): Rect {
  if (!Number.isFinite(aspect) || aspect <= 0 || container.w <= 0 || container.h <= 0) {
    return { ...container };
  }
  let w = Math.min(container.w, container.h * aspect, maxW);
  let h = w / aspect;
  if (h > Math.min(container.h, maxH)) {
    h = Math.min(container.h, maxH);
    w = h * aspect;
  }
  return {
    x: container.x + (container.w - w) / 2,
    y: container.y + (container.h - h) / 2,
    w,
    h,
  };
}

/**
 * 网格卡片里照片实际占的矩形(morph 起点):
 *  - fit(完整构图): 照片在方形格子里留边, 起点是 contain 矩形;
 *  - fill(填满): 照片裁满整格, 起点就是卡片本身, morph 途中靠
 *    克隆图的 object-cover 逐步"展开"被裁掉的部分。
 */
export function sourceRect(card: Rect, aspect: number, fit: "fit" | "fill"): Rect {
  return fit === "fill" ? { ...card } : containRect(card, aspect);
}

/** 矩形插值: p 可略超 [0,1](弹簧过冲时克隆图跟着过冲一点, 是形变不是错误) */
export function interpRect(a: Rect, b: Rect, p: number): Rect {
  return {
    x: lerp(a.x, b.x, p),
    y: lerp(a.y, b.y, p),
    w: Math.max(1, lerp(a.w, b.w, p)),
    h: Math.max(1, lerp(a.h, b.h, p)),
  };
}

/**
 * 选中框/胶囊四边弹簧分配: 朝运动方向的那条边是"前导边"(stiff, 先到),
 * 背后那条是"后随边"(gentle, 晚到) —— 两边到达时间差就是拉伸感。
 * 返回顺序 [left, top, right, bottom], 与 animateSpring 的 dims 对齐。
 * 某轴没动时两边都 gentle(等宽平移不拉伸)。
 */
export function edgeSpringConfigs(
  from: Rect,
  to: Rect,
): [SpringConfig, SpringConfig, SpringConfig, SpringConfig] {
  const lead = MOTION_TUNING.morphLead;
  const trail = MOTION_TUNING.morphTrail;
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const left = dx > 0.5 ? trail : dx < -0.5 ? lead : trail;
  const right = dx > 0.5 ? lead : dx < -0.5 ? trail : trail;
  const top = dy > 0.5 ? trail : dy < -0.5 ? lead : trail;
  const bottom = dy > 0.5 ? lead : dy < -0.5 ? trail : trail;
  return [left, top, right, bottom];
}

/**
 * morph 距离太远就瞬移: 选中框跨屏飞过去只会是一条拉长的色带,
 * 还会穿过工具栏。阈值 = 视口高 × MOTION_TUNING.morphSnapRatio。
 */
export function shouldSnapMorph(from: Rect, to: Rect, viewportH: number): boolean {
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  return Math.hypot(dx, dy) > viewportH * MOTION_TUNING.morphSnapRatio;
}

/** 矩形是否变了(>0.5px): 选中框在列数/面板/窗口变化后据此决定重贴 */
export function rectChanged(a: Rect | null, b: Rect): boolean {
  if (!a) return true;
  return Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5
    || Math.abs(a.w - b.w) > 0.5 || Math.abs(a.h - b.h) > 0.5;
}

/** FLIP invert 位移: 元素已在新布局, 先用 transform 把它推回旧位置 */
export function flipDelta(prev: Rect, next: Rect): { x: number; y: number } {
  return { x: prev.x - next.x, y: prev.y - next.y };
}

/**
 * 切图方向: 显式方向优先(→ 键在最后一张回卷到第一张, 方向仍是 +1);
 * 没给方向时按索引差推断(撤销跳回某张)。同图返回 0(不滑)。
 */
export function navigationDirection(
  from: number,
  to: number,
  explicit?: number,
): -1 | 0 | 1 {
  if (explicit) return explicit > 0 ? 1 : -1;
  if (to === from) return 0;
  return to > from ? 1 : -1;
}

/**
 * 滚轮缩放因子: 连续化。旧行为每格 ×1.15; 触控板是大量小 deltaY 事件,
 * 离散 ×1.15 会一格飞一截。按 deltaY 指数映射: deltaY=-100(典型一格)
 * 恰好 ×1.15, 小 delta 等比缩小。deltaMode: 0=像素 1=行 2=页。
 * 单事件封顶 ×1.6, 防驱动一口气报一个巨大的 delta 把图甩飞。
 */
export function wheelZoomFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 400 : deltaY;
  const exponent = Math.max(-Math.log(1.6), Math.min(Math.log(1.6), (-px * Math.log(1.15)) / 100));
  return Math.exp(exponent);
}

/**
 * toast 形变(p=弹簧进度, 可过冲 >1):
 * 入场时横向拉伸 1.05 / 纵向压扁 0.94(液态感), 随 p 收回 1;
 * 过冲段 p>1 时反向微 squash, 就是回弹。位移从上方落下。
 */
export function toastTransform(p: number): {
  opacity: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
} {
  return {
    opacity: clamp01(p * 1.6),
    translateY: (p - 1) * MOTION_TUNING.toastRisePx,
    scaleX: lerp(MOTION_TUNING.toastStretchX, 1, p),
    scaleY: lerp(MOTION_TUNING.toastStretchY, 1, p),
  };
}

/**
 * 查看器共享元素过渡的 chrome 错峰(p=morph 进度):
 * 黑底先压暗、照片舞台在后段接管克隆图、工具栏/底部提示最后浮现。
 * 关闭时 p 反向走同一条曲线, 顺序自然倒过来。
 */
export function morphChrome(p: number): {
  backdrop: number;
  stage: number;
  chrome: number;
} {
  return {
    backdrop: smoothstep(p, 0, 0.7),
    stage: smoothstep(p, 0.72, 1),
    chrome: smoothstep(p, 0.55, 1),
  };
}

/** 弹窗/菜单生长的缩放: p 过冲时跟着过冲一点点(弹簧感), 封顶防夸张 */
export function growScale(p: number, from = MOTION_TUNING.dialogFromScale): number {
  return Math.min(1.02, lerp(from, 1, p));
}
