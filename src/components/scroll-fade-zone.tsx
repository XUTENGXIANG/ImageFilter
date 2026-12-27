// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later

// 滚动容器包装 — 原先在滚动时于上下边缘叠加渐变遮罩, 已按要求移除, 只保留布局容器。
export function ScrollFadeZone({
  children,
  className = "relative flex-1 min-h-0",
}: {
  children: React.ReactNode;
  /** 默认是"吃掉剩余高度的中间层"; 网格铺满整个区域时由调用方改成 absolute inset-0 */
  className?: string;
}) {
  return <div className={className}>{children}</div>;
}
