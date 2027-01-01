// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * 详情栏「进文件夹自动展开」的触发键(2027-01-01 用户修正):
 * 只有打开**有图片**的文件夹才弹, 空文件夹/无图片不弹。
 *
 * 三态, 缺一不可:
 * - `null`  = 文件夹还在扫描, 图片数未定版 —— 什么都不做, 也不清记忆。
 *   同文件夹刷新(F5)会短暂回到这一态, 靠它区分「刷新」与「换文件夹」:
 *   刷新后键回到同一文件夹, 不重复展开, 手动收起得以尊重。
 * - `""`    = 已定版且无图片(空文件夹/只有视频/未选文件夹) —— 不展开,
 *   并清掉上次展开记忆, 之后再进有图文件夹仍会弹。
 * - 文件夹路径 = 已定版且有图片 —— 展开(同一文件夹只展开一次)。
 */
export function folderExpandKey(
  folder: string,
  loading: boolean,
  imageCount: number,
): string | null {
  if (loading) return null;
  return folder && imageCount > 0 ? folder : "";
}

/** 推进展开状态机: 返回新的「上次自动展开文件夹」与本次是否展开。 */
export function advanceExpand(
  lastExpanded: string | null,
  key: string | null | undefined,
): { lastExpanded: string | null; expand: boolean } {
  if (key === null || key === undefined) return { lastExpanded, expand: false };
  if (key === "") return { lastExpanded: null, expand: false };
  if (key === lastExpanded) return { lastExpanded, expand: false };
  return { lastExpanded: key, expand: true };
}
