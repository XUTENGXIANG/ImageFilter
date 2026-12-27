// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import type { AnalysisResult } from "./types";

/**
 * AI 分析完成汇总。
 *
 * 为什么需要它: 卡片徽标只在照片"有问题"时出现(模糊/过曝/欠曝/重复/最佳),
 * 一批照片全部正常时界面上**什么都不发生** —— 用户实机反馈"AI 分析不输出",
 * 而后端日志显示 4 张全部分析成功、重复组为 0。分析跑完必须给一句明确结果,
 * 哪怕结论是"全部正常"。
 */
export interface AnalysisSummary {
  /** 本次请求分析的张数 */
  requested: number;
  /** 实际收到结果的张数(少于 requested 说明有结果没回写) */
  received: number;
  blurry: number;
  overexposed: number;
  underexposed: number;
  /** 重复组内非最佳的张数(卡片挂"重复"徽标的那些) */
  duplicate: number;
  /** 重复组内最佳的张数(卡片挂"最佳"徽标) */
  best: number;
  /** 没有任何问题标记的张数 */
  clean: number;
}

/** 只统计本次分析的 paths, 不把之前保留的其它照片结果算进来。 */
export function summarizeAnalysis(
  results: Record<string, AnalysisResult>,
  paths: string[],
): AnalysisSummary {
  const s: AnalysisSummary = {
    requested: paths.length,
    received: 0,
    blurry: 0,
    overexposed: 0,
    underexposed: 0,
    duplicate: 0,
    best: 0,
    clean: 0,
  };
  for (const p of paths) {
    const r = results[p];
    if (!r) continue;
    s.received += 1;
    if (r.isBlurry) s.blurry += 1;
    if (r.isOverexposed) s.overexposed += 1;
    if (r.isUnderexposed) s.underexposed += 1;
    // duplicateGroup 缺席(undefined)或旧后端的 null 都表示不在组内;
    // 组号 0 是合法组号, 必须用 != null 判断, 不能用真值判断。
    const inGroup = r.duplicateGroup != null;
    if (inGroup && !r.isBestInGroup) s.duplicate += 1;
    if (r.isBestInGroup) s.best += 1;
    if (!r.isBlurry && !r.isOverexposed && !r.isUnderexposed && !inGroup) {
      s.clean += 1;
    }
  }
  return s;
}

/**
 * 把 find_duplicates 的结果合并进第一步(模糊/曝光)结果。
 * 只有真正在组内的照片才合并; 不在组内的返回项是全 false 的占位结果,
 * 合并会把第一步的模糊/曝光标记抹掉, 必须跳过。
 */
export function mergeDuplicateResults(
  results: Record<string, AnalysisResult>,
  dups: AnalysisResult[],
): Record<string, AnalysisResult> {
  const next = { ...results };
  for (const d of dups) {
    if (d.duplicateGroup != null) {
      next[d.path] = { ...(next[d.path] || ({} as AnalysisResult)), ...d };
    }
  }
  return next;
}
