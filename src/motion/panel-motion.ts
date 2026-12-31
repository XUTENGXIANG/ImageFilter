// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 主界面四悬浮面板收展的呈现映射(纯函数, 可单测): 输入展开进度
// p(0=收起, 1=展开, 弹簧可过冲), 输出壳/内容/把手的 opacity、
// 位移、缩放、圆角。与查看器控制栏同一语言: 壳从边缘生长、内容
// 交错浮现、收起向边缘收缩; 把手在收起末段才 materialize,
// 展开初段即退场, 两者不重叠打架。
import { clamp01, lerp, smoothstep } from "./geometry";
import { MOTION_TUNING } from "./spring";

export interface PanelMotionFrame {
  /** 壳(卡片本体)不透明度 */
  shellOpacity: number;
  /** 内容不透明度(交错: 后于壳浮现) */
  contentOpacity: number;
  /** 内容沿收展方向的位移(px, 正=向展开方向外侧偏移, 随 p 归零) */
  contentOffsetPx: number;
  /** 壳缩放(锚点在边缘侧, 由调用方设 transform-origin) */
  shellScale: number;
  /** 壳圆角(px): 收起更圆, 展开落回 rounded-2xl */
  radiusPx: number;
  /** 收起态把手不透明度(仅左右面板用) */
  handleOpacity: number;
  /** 把手缩放: 从边缘长出来 */
  handleScale: number;
}

export function panelMotionFrame(p: number): PanelMotionFrame {
  const t = MOTION_TUNING;
  const c = clamp01(p);
  return {
    shellOpacity: smoothstep(c, 0, 0.55),
    contentOpacity: smoothstep(c, 0.3, 1),
    contentOffsetPx: t.panelContentRisePx * (1 - smoothstep(c, 0.3, 1)),
    // 过冲保留: p>1 时 scale 略大于 1 再落回, 是弹簧的呼吸感
    shellScale: lerp(t.panelFromScale, 1, p),
    radiusPx: lerp(t.panelRadiusFromPx, t.panelRadiusToPx, c),
    handleOpacity: 1 - smoothstep(c, 0.08, 0.45),
    handleScale: lerp(0.8, 1, 1 - smoothstep(c, 0.08, 0.45)),
  };
}

/** 尺寸(高/宽) → 展开进度; 尺寸弹簧过冲时 p 可略超 1 */
export function panelProgress(size: number, collapsed: number, expanded: number): number {
  if (expanded <= collapsed) return size >= expanded ? 1 : 0;
  return (size - collapsed) / (expanded - collapsed);
}
