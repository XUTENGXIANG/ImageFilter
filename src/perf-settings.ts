// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
// 性能档位(设置批 2027-01-01): 省电/均衡/极速, 影响缩略图并发与邻图预取。
export type PerfTier = "eco" | "balanced" | "turbo";
export const PERF_TIER_KEY = "imagefilter-perf-tier";
export interface PerfProfile { workersCap: number; prefetchRadius: number; priorityCount: number }
export const PERF_PROFILES: Record<PerfTier, PerfProfile> = {
  eco: { workersCap: 2, prefetchRadius: 1, priorityCount: 48 },
  balanced: { workersCap: 6, prefetchRadius: 2, priorityCount: 96 },
  turbo: { workersCap: 8, prefetchRadius: 3, priorityCount: 160 },
};
export function readPerfTier(): PerfTier {
  try {
    const v = localStorage.getItem(PERF_TIER_KEY);
    return v === "eco" || v === "turbo" ? v : "balanced";
  } catch { return "balanced"; }
}
export function writePerfTier(t: PerfTier) {
  try { localStorage.setItem(PERF_TIER_KEY, t); } catch {}
}
export function perfProfile(t: PerfTier = readPerfTier()): PerfProfile {
  return PERF_PROFILES[t];
}
