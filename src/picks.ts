// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 精选导出的筛选逻辑(纯函数, 与展示/后端无关, 可单测)。
import type { Label } from "./labels";

/** 精选条件: 星级下限与色标集合, 两者都设时取交集(与工具栏筛选同口径)。 */
export interface PickCriteria {
  /** 至少几星(0 = 不限星级) */
  minStars: number;
  /** 指定色标(空 = 不限色标); 命中任一即算 */
  labels: Label[];
}

export function matchesPicks(
  rating: number,
  label: Label | undefined,
  criteria: PickCriteria,
): boolean {
  if (criteria.minStars > 0 && rating < criteria.minStars) return false;
  if (criteria.labels.length > 0 && (!label || !criteria.labels.includes(label))) return false;
  // 两个条件都没设 = 没有"精选"可言, 不能把全部照片都导出去
  if (criteria.minStars <= 0 && criteria.labels.length === 0) return false;
  return true;
}

/** 从当前照片列表里挑出符合条件的路径(保持列表顺序)。 */
export function pickPaths<T extends { path: string }>(
  photos: T[],
  ratings: Record<string, number>,
  labels: Record<string, Label>,
  criteria: PickCriteria,
): string[] {
  return photos
    .filter((p) => matchesPicks(ratings[p.path] ?? 0, labels[p.path], criteria))
    .map((p) => p.path);
}
