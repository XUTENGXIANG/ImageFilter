// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 查看器缩放的纯计算: 适应窗口比例、1:1 比例、锚点平移、平移边界、比例显示。
// 从 viewer.tsx 抽出来是为了能单独测 —— 这些公式错一点, 画面就会跳/飞出屏幕,
// 而组件里测不了。坐标系约定与 viewer.tsx 一致:
//   屏幕坐标 = scale × 布局坐标 + offset, 原点在图片区容器中心(= 图片布局盒中心)。

export interface Point { x: number; y: number }
export interface Size { w: number; h: number }

/** 既有缩放上下限(滚轮/键盘/1:1 共用, 不要各写一份) */
export const MIN_SCALE = 0.2;
export const MAX_SCALE = 8;

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** 适应窗口比例 = 布局盒 / 自然尺寸。任一尺寸为 0(图还没就绪)返回 0。
 *  布局盒是 offsetWidth/offsetHeight, 不含 transform, 旋转 90/270 下同样成立。 */
export function fitScale(layout: Size, natural: Size): number {
  if (!layout.w || !layout.h || !natural.w || !natural.h) return 0;
  return Math.min(layout.w / natural.w, layout.h / natural.h);
}

/** 1:1(一个图像像素 = 一个屏幕像素)对应的 scale。fit 为 0 返回 0。
 *  夹到上下限: 超大图 1/fit 可能 > 8, 那时到不了真 1:1, 停在 8 倍。 */
export function pixelScale(fit: number): number {
  if (!fit) return 0;
  return clampScale(1 / fit);
}

/** 以 anchor 为锚点从 scale 缩到 k 时的新 offset:
 *  要求 anchor 下的图面点缩放前后停在同一个屏幕点。
 *    之前 anchor = scale·p + offset  → p = (anchor − offset) / scale
 *    之后 anchor = k·p + offset'     → offset' = anchor − k·(anchor − offset)/scale */
export function anchoredOffset(anchor: Point, offset: Point, scale: number, k: number): Point {
  if (!scale) return offset;
  return {
    x: anchor.x - (k * (anchor.x - offset.x)) / scale,
    y: anchor.y - (k * (anchor.y - offset.y)) / scale,
  };
}

/** 同一张图换了更高清的源(内嵌预览 → 全解码)后, 把锚点上的图面内容钉回原位:
 *  自然尺寸变成原来的 r 倍, 锚点到 offset 的距离也要放大 r 倍。 */
export function reanchoredOffset(anchor: Point, offset: Point, ratio: Point): Point {
  return {
    x: anchor.x - ratio.x * (anchor.x - offset.x),
    y: anchor.y - ratio.y * (anchor.y - offset.y),
  };
}

/** 平移边界: 图片居中显示, offset 最多把图边推到容器边, 不能把图拖丢到屏幕外。
 *  显示尺寸 = 布局盒 × scale; 旋转 90/270 时宽高互换。
 *  图比容器小的一轴不许平移(offset 归 0), 免得小图被拖偏。 */
/** 平移边界的半幅: offset 允许在 [-maxX, maxX] × [-maxY, maxY] 内。
 *  clampOffset(硬钳)与查看器的橡皮筋/惯性回弹共用同一份边界定义,
 *  免得拖拽时一个边界、松手回弹到另一个边界。 */
export function panBounds(
  layout: Size,
  scale: number,
  container: Size,
  rotation = 0,
): { maxX: number; maxY: number } {
  const quarterTurn = ((rotation % 180) + 180) % 180 === 90;
  const shownW = (quarterTurn ? layout.h : layout.w) * scale;
  const shownH = (quarterTurn ? layout.w : layout.h) * scale;
  return {
    maxX: Math.max(0, (shownW - container.w) / 2),
    maxY: Math.max(0, (shownH - container.h) / 2),
  };
}

export function clampOffset(
  offset: Point,
  layout: Size,
  scale: number,
  container: Size,
  rotation = 0,
): Point {
  const { maxX, maxY } = panBounds(layout, scale, container, rotation);
  return {
    x: Math.min(maxX, Math.max(-maxX, offset.x)),
    y: Math.min(maxY, Math.max(-maxY, offset.y)),
  };
}

/** 当前显示比例的百分比(100 = 1:1)。fit 还没测出来(图未就绪)返回 null,
 *  界面此时只显示"适应"字样, 不要编一个数字。 */
export function zoomPercent(scale: number, fit: number): number | null {
  if (!fit) return null;
  return Math.round(scale * fit * 100);
}
