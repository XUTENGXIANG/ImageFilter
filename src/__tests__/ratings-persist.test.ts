// Copyright (c) 2026 XUTENGXIANG
// SPDX-License-Identifier: AGPL-3.0-or-later
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRatingsPersister } from "../ratings-persist";

describe("createRatingsPersister", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("防抖合并: 连改多次只写最新一份", () => {
    const write = vi.fn();
    const p = createRatingsPersister({ onError: vi.fn(), write, delayMs: 300 });
    p.persist({ a: 1 });
    p.persist({ a: 2 });
    p.persist({ a: 3, b: 5 });
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(JSON.stringify({ a: 3, b: 5 }));
  });

  it("flush 立刻同步写, 且不重复写", () => {
    const write = vi.fn();
    const p = createRatingsPersister({ onError: vi.fn(), write, delayMs: 300 });
    p.flush(); // 没有待写的: 无事发生
    expect(write).not.toHaveBeenCalled();
    p.persist({ a: 4 });
    p.flush();
    expect(write).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("写入失败走 onError, 不抛、不静默", () => {
    const onError = vi.fn();
    const boom = new Error("quota");
    const p = createRatingsPersister({
      onError,
      write: () => {
        throw boom;
      },
      delayMs: 300,
    });
    p.persist({ a: 1 });
    expect(() => vi.advanceTimersByTime(300)).not.toThrow();
    expect(onError).toHaveBeenCalledWith(boom);
  });
});
