// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 大文件夹缩略图调度纯逻辑(2027-01-01 实机 958 张 RAW 卡顿修复)。
//
// 病灶: 旧实现把 958 条路径一次全发给后端, 且每收到一张就
// setThumbnails({...prev}) —— 958 次整表复制 + 958 次 App/网格重渲染,
// 缩略图越出越卡。这里把三件事抽成可测纯函数:
//   1. 已知缩略图不重发(同文件夹重开零任务, 秒开);
//   2. 可视区优先: 前 PRIORITY 张先发, 其余后台补齐;
//   3. 进度合并: 调用方攒批后一次 setState(见 useScanner 的 flush)。

/** 首屏优先张数: 约覆盖 8 列 × 6 行 + 两屏预滚, 首屏 <2s 的预算锚点。 */
export const THUMB_PRIORITY_COUNT = 96;
/** 进度合并窗口: 80ms 或攒满 64 张先到者触发一次 setState。 */
export const THUMB_FLUSH_MS = 80;
export const THUMB_FLUSH_MAX = 64;

export interface ThumbPlan {
  /** 首批(可视区优先) */
  priority: string[];
  /** 后台补齐 */
  rest: string[];
  /** 已有缩略图、跳过不发的张数 */
  skipped: number;
}

export function planThumbnails(
  paths: string[],
  known: Record<string, string>,
  force = false,
  priorityCount: number = THUMB_PRIORITY_COUNT,
): ThumbPlan {
  // __err__ 是失败标记不是缓存: 重开文件夹要重试, 不能当已有跳过
  const missing = force ? [...paths] : paths.filter((p) => !known[p] || known[p] === "__err__");
  return {
    priority: missing.slice(0, priorityCount),
    rest: missing.slice(priorityCount),
    skipped: paths.length - missing.length,
  };
}

/** 同目录重复打开去重判定: 在途同路径且非强制刷新 → 合并到在途任务。 */
export function shouldMergeLoad(
  inFlightPath: string | null,
  nextPath: string,
  force: boolean,
): boolean {
  return !force && inFlightPath !== null && inFlightPath === nextPath;
}
