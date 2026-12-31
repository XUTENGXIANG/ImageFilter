// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 精选导出的筛选逻辑(纯函数, 与展示/后端无关, 可单测)。

/** 精选条件: 只剩星级下限(与工具栏星级筛选同口径)。 */
export interface PickCriteria {
  /** 至少几星(0 = 没设条件, 不匹配任何照片 —— 见 matchesPicks) */
  minStars: number;
}

export function matchesPicks(rating: number, criteria: PickCriteria): boolean {
  // 没设条件 = 没有"精选"可言, 不能把全部照片都导出去
  if (criteria.minStars <= 0) return false;
  return rating >= criteria.minStars;
}

/** 从当前照片列表里挑出符合条件的路径(保持列表顺序)。 */
export function pickPaths<T extends { path: string }>(
  photos: T[],
  ratings: Record<string, number>,
  criteria: PickCriteria,
): string[] {
  return photos
    .filter((p) => matchesPicks(ratings[p.path] ?? 0, criteria))
    .map((p) => p.path);
}
