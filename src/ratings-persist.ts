// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * 星级本机落盘(localStorage `imagefilter-ratings`)的唯一入口。
 *
 * 为什么防抖合并: 评分 map 随用过的照片数增长, 连打星/连按撤销时每次都
 * JSON.stringify 全表 + setItem 是白烧主线程。只保留最新一份, 停手
 * `delayMs` 后写一次; 关窗前由调用方 `flush()` 同步补写, 不丢最后一批。
 *
 * 失败不许静默: 以前四处调用点都是 `catch {}` —— 配额满了星级悄悄不落盘,
 * 重启后全没了用户才发现。失败走 `onError`(调用方负责日志 + toast)。
 */
export const RATINGS_STORAGE_KEY = "imagefilter-ratings";
export const RATINGS_PERSIST_DELAY_MS = 300;

export interface RatingsPersister {
  /** 安排落盘(防抖合并, 只写最新一份) */
  persist(next: Record<string, number>): void;
  /** 立刻同步写掉待落盘的那份(关窗前调用); 没有待写的则无事发生 */
  flush(): void;
}

export function createRatingsPersister(opts: {
  onError: (err: unknown) => void;
  delayMs?: number;
  write?: (serialized: string) => void;
}): RatingsPersister {
  const delayMs = opts.delayMs ?? RATINGS_PERSIST_DELAY_MS;
  const write =
    opts.write ??
    ((serialized: string) => localStorage.setItem(RATINGS_STORAGE_KEY, serialized));
  let pending: Record<string, number> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;

  const flush = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (pending === null) return;
    const next = pending;
    pending = null;
    try {
      write(JSON.stringify(next));
    } catch (err) {
      opts.onError(err);
    }
  };

  return {
    persist(next) {
      pending = next;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(flush, delayMs);
    },
    flush,
  };
}
